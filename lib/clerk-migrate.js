// One-time re-link of site data after moving from the Clerk DEVELOPMENT instance to PRODUCTION.
//
// Clerk's migration gives every user a new `user_...` id in production and stores their old
// development id in `external_id`. Everything CapeSearch keeps per login is keyed by that id, so this
// rewrites old ids to new ones everywhere in KV:
//
//   renamed keys     user-minecraft:{id}  following:{id}  notifs:{id}  notifs-seen:{id}
//                    saved-cats:{id}  saved-cat:{id}:{cat}  follower-display:{uuid}:{id}
//   rewritten values claimed:{uuid}.clerkUserId          followers:{uuid} (ZSET members)
//                    comments:{uuid} .authorClerkId       reports / reports-dismissed .reporterClerkId
//
// Safe to run more than once (only OLD ids are mapped, so a second run finds nothing to do).
// A dry run computes everything and writes nothing. Existing data under a NEW id is never
// overwritten: such keys are reported as conflicts and left for a person to look at.

const CLERK_API = 'https://api.clerk.com/v1';

// old dev id -> new prod id, from the production instance (needs CLERK_SECRET_KEY = sk_live_...)
async function fetchIdMap(secretKey, fetchImpl = fetch) {
  if (!secretKey || !/^sk_live_/.test(secretKey)) throw new Error('CLERK_SECRET_KEY must be the production secret key (sk_live_...)');
  const map = new Map();
  let users = 0;
  for (let offset = 0; offset < 100000; offset += 500) {
    const r = await fetchImpl(`${CLERK_API}/users?limit=500&offset=${offset}&order_by=created_at`, {
      headers: { Authorization: `Bearer ${secretKey}` }, signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw new Error('Clerk API error ' + r.status);
    const page = await r.json();
    const list = Array.isArray(page) ? page : (page && page.data) || [];
    for (const u of list) {
      users++;
      const oldId = u.external_id;
      if (typeof oldId === 'string' && /^user_[A-Za-z0-9]+$/.test(oldId) && oldId !== u.id) map.set(oldId, u.id);
    }
    if (list.length < 500) break;
  }
  return { map, users };
}

// One production user's old id (external_id), for authorising the owner before their data moves
async function fetchExternalId(secretKey, userId, fetchImpl = fetch) {
  if (!secretKey || !userId) return null;
  const r = await fetchImpl(`${CLERK_API}/users/${encodeURIComponent(userId)}`, {
    headers: { Authorization: `Bearer ${secretKey}` }, signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) return null;
  const u = await r.json();
  return u && typeof u.external_id === 'string' ? u.external_id : null;
}

async function scanKeys(kv, pattern) {
  const keys = [];
  let cursor = '0';
  for (let guard = 0; guard < 10000; guard++) {
    const [res] = await kv([['SCAN', cursor, 'MATCH', pattern, 'COUNT', '1000']]);
    if (!Array.isArray(res)) throw new Error('KV scan failed for ' + pattern);
    cursor = String(res[0]);
    keys.push(...(res[1] || []));
    if (cursor === '0') break;
  }
  return keys;
}

// ZSET helpers: [[member, score], ...]
function pairs(flat) {
  const out = [];
  for (let i = 0; Array.isArray(flat) && i + 1 < flat.length; i += 2) out.push([flat[i], flat[i + 1]]);
  return out;
}

// Runs one pipeline per chunk instead of one request per item (Vercel functions are short-lived).
async function batch(kv, cmds, size = 400) {
  const out = [];
  for (let i = 0; i < cmds.length; i += size) out.push(...await kv(cmds.slice(i, i + size)));
  return out;
}

async function migrate(kv, idMap, { dryRun = true } = {}) {
  const report = {
    dryRun, usersMapped: idMap.size,
    renamed: 0, claims: 0, followers: 0, comments: 0, reports: 0,
    conflicts: [], skippedUnmapped: 0,
  };
  const writes = [];

  // ── 1. keys whose NAME contains the user id ──
  const RENAMES = [
    { match: 'user-minecraft:user_*', re: /^(user-minecraft:)(user_[A-Za-z0-9]+)$/ },
    { match: 'following:user_*',      re: /^(following:)(user_[A-Za-z0-9]+)$/ },
    { match: 'notifs:user_*',         re: /^(notifs:)(user_[A-Za-z0-9]+)$/ },
    { match: 'notifs-seen:user_*',    re: /^(notifs-seen:)(user_[A-Za-z0-9]+)$/ },
    { match: 'saved-cats:user_*',     re: /^(saved-cats:)(user_[A-Za-z0-9]+)$/ },
    { match: 'saved-cat:user_*',      re: /^(saved-cat:)(user_[A-Za-z0-9]+)(:.+)$/ },
    { match: 'follower-display:*',    re: /^(follower-display:[0-9a-f]{32}:)(user_[A-Za-z0-9]+)$/ },
  ];
  const moves = [];
  for (const { match, re } of RENAMES) {
    for (const key of await scanKeys(kv, match)) {
      const m = key.match(re);
      if (!m) continue;
      const newId = idMap.get(m[2]);
      if (!newId) { report.skippedUnmapped++; continue; }
      moves.push([key, m[1] + newId + (m[3] || '')]);
    }
  }
  const exists = await batch(kv, moves.map(([, dest]) => ['EXISTS', dest]));
  moves.forEach(([key, dest], i) => {
    if (Number(exists[i]) > 0) { report.conflicts.push(`${key} -> ${dest} (destination already exists)`); return; }
    writes.push(['RENAMENX', key, dest]);
    report.renamed++;
  });

  // ── 2. claims: claimed:{uuid} JSON .clerkUserId ──
  const claimKeys = await scanKeys(kv, 'claimed:*');
  const claimVals = await batch(kv, claimKeys.map(k => ['GET', k]));
  claimKeys.forEach((key, i) => {
    let v; try { v = JSON.parse(claimVals[i]); } catch { return; }
    const newId = v && idMap.get(v.clerkUserId);
    if (!newId) return;
    v.clerkUserId = newId;
    writes.push(['SET', key, JSON.stringify(v)]);
    report.claims++;
  });

  // ── 3. follower lists: followers:{uuid} members are user ids ──
  const folKeys = await scanKeys(kv, 'followers:*');
  const folVals = await batch(kv, folKeys.map(k => ['ZRANGE', k, '0', '-1', 'WITHSCORES']));
  folKeys.forEach((key, i) => {
    for (const [member, score] of pairs(folVals[i])) {
      const newId = idMap.get(member);
      if (!newId) continue;
      writes.push(['ZREM', key, member], ['ZADD', key, String(score), newId]);
      report.followers++;
    }
  });

  // ── 4/5. JSON members inside sorted sets (comment authors, report authors) ──
  const jsonSets = [
    { keys: await scanKeys(kv, 'comments:*'), field: 'authorClerkId', counter: 'comments' },
    { keys: ['reports', 'reports-dismissed'], field: 'reporterClerkId', counter: 'reports' },
  ];
  for (const { keys, field, counter } of jsonSets) {
    const vals = await batch(kv, keys.map(k => ['ZRANGE', k, '0', '-1', 'WITHSCORES']));
    keys.forEach((key, i) => {
      for (const [member, score] of pairs(vals[i])) {
        let obj; try { obj = JSON.parse(member); } catch { continue; }
        const newId = obj && idMap.get(obj[field]);
        if (!newId) continue;
        obj[field] = newId;
        writes.push(['ZREM', key, member], ['ZADD', key, String(score), JSON.stringify(obj)]);
        report[counter]++;
      }
    });
  }

  report.writes = writes.length;
  if (!dryRun && writes.length) await batch(kv, writes, 300);
  return report;
}

module.exports = { fetchIdMap, fetchExternalId, migrate, _internal: { scanKeys, pairs } };
