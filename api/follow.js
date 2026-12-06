// Unified follow API — all follow endpoints in one file (Vercel Hobby = 12 fn limit).
//
// POST /api/follow
//   Body: { targetUuid, mcUuid }   (who is following comes from the Authorization token)
//   Returns: { following: bool, followersCount: number }
//
// GET /api/follow?action=status&targetUuid=       (token optional: only needed for "am I following?")
//   Returns: { following: bool, followersCount: N }
//
// GET /api/follow?action=following&uuid=&limit=50  (public: who the OWNER of profile `uuid` follows)
//   Returns: { following: [{uuid, name}] }
//
// GET /api/follow?action=followers&uuid=&limit=50
//   Returns: { followers: [{name, mcUuid}] }
//
// GET /api/follow?action=notifications[&mcUuid=]  (Authorization token required; mcUuid = the account whose inbox to read)
//   Returns: { notifications: [{type,fromName,fromMcUuid,profileUuid,ts,seen}], unseenCount: N }
//
// GET /api/follow?action=mark-seen              (Authorization token required)
//   Marks all notifications as seen. Returns: { ok: true }
//
// KV keys (a follow belongs to the follower's MINECRAFT ACCOUNT, so each account a login has claimed keeps its own list):
//   following-mc:{followerMcUuid}               ZSET  score=ts, member=targetUuid
//   followers:{targetUuid}                      ZSET  score=ts, member=followerMcUuid  (older entries: clerkUserId)
//   follower-display:{targetUuid}:{member}      STRING JSON {name, mcUuid}
//   following:{clerkUserId}                     OLD per-login list, moved onto the accounts once by migrateFollows()
//   follow-migrated:{clerkUserId}               '1' once that move is done
//   notifs-mc:{mcUuid}                          ZSET  score=ts, member=JSON notif (last 50)  one inbox per Minecraft account
//   notifs-seen-mc:{mcUuid}                     STRING last-seen timestamp
//   notifs:{clerkUserId} / notifs-seen:{clerkUserId}   OLD per-login inbox, moved onto the accounts once by migrateNotifs()
//   notifs-migrated:{clerkUserId}               '1' once that move is done

const { authUser, unauthorized } = require('../lib/auth');

async function kvPipeline(url, token, commands) {
  try {
    const res = await fetch(`${url}/pipeline`, {
      method:  'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body:    JSON.stringify(commands),
      signal:  AbortSignal.timeout(5000),
    });
    if (!res.ok) return commands.map(() => null);
    const data = await res.json();
    return Array.isArray(data) ? data.map(d => d.result ?? null) : commands.map(() => null);
  } catch {
    return commands.map(() => null);
  }
}

const HEX32 = /^[0-9a-f]{32}$/;

// Moves a login's OLD follow list (one list per login, shared by every account they claimed) onto the
// individual Minecraft accounts, using the account that was active when each follow was made.
// Runs at most once per login; harmless if run twice.
async function ensureMigrated(url, token, clerkId) {
  if (!clerkId) return;
  const [done] = await kvPipeline(url, token, [['GET', `follow-migrated:${clerkId}`]]);
  if (done) return;
  const [raw, userMcRaw] = await kvPipeline(url, token, [
    ['ZRANGE', `following:${clerkId}`, '0', '-1', 'WITHSCORES'],
    ['GET', `user-minecraft:${clerkId}`],
  ]);
  let accounts = [];
  try { const p = userMcRaw ? JSON.parse(userMcRaw) : []; accounts = Array.isArray(p) ? p : [p]; } catch {}
  const first = accounts[0] && accounts[0].minecraftUuid ? String(accounts[0].minecraftUuid).replace(/-/g, '').toLowerCase() : '';
  const list = [];
  if (Array.isArray(raw)) for (let i = 0; i + 1 < raw.length; i += 2) list.push({ t: String(raw[i]), ts: String(raw[i + 1]) });
  if (list.length && !first) return;               // nothing to attach the old list to yet: try again later
  if (list.length) {
    const displays = await kvPipeline(url, token, list.map(x => ['GET', `follower-display:${x.t}:${clerkId}`]));
    const cmds = [];
    list.forEach((x, i) => {
      let info = null;
      try { info = displays[i] ? JSON.parse(displays[i]) : null; } catch {}
      const m = info && HEX32.test(String(info.mcUuid || '')) ? String(info.mcUuid) : first;
      const acc = accounts.find(a => String(a.minecraftUuid || '').replace(/-/g, '').toLowerCase() === m);
      const name = (info && info.name) || (acc && acc.minecraftName) || 'Unknown';
      cmds.push(
        ['ZADD', `following-mc:${m}`, x.ts, x.t],
        ['ZREM', `followers:${x.t}`, clerkId],
        ['ZADD', `followers:${x.t}`, x.ts, m],
        ['SET',  `follower-display:${x.t}:${m}`, JSON.stringify({ name, mcUuid: m })],
        ['DEL',  `follower-display:${x.t}:${clerkId}`],
      );
    });
    cmds.push(['DEL', `following:${clerkId}`]);
    const res = await kvPipeline(url, token, cmds);
    if (!Array.isArray(res) || res[res.length - 1] === null) return;   // the write failed: leave the old list alone and retry next time
  }
  await kvPipeline(url, token, [['SET', `follow-migrated:${clerkId}`, '1']]);
}

// The viewer's linked accounts and which one is selected (?mcUuid=, falling back to the first).
async function activeAccount(url, token, clerkId, wanted) {
  const [raw] = await kvPipeline(url, token, [['GET', `user-minecraft:${clerkId}`]]);
  let accounts = [];
  try { const p = raw ? JSON.parse(raw) : []; accounts = Array.isArray(p) ? p : [p]; } catch {}
  const norm = u => String(u || '').replace(/-/g, '').toLowerCase();
  const want = norm(wanted);
  const acc = accounts.find(a => norm(a.minecraftUuid) === want) || accounts[0];
  return { uuid: acc ? norm(acc.minecraftUuid) : '', accounts: accounts.map(a => norm(a.minecraftUuid)).filter(Boolean) };
}

// Moves a login's OLD single inbox onto the Minecraft accounts it was about (each notification carries
// profileUuid). Runs at most once per login; harmless if run twice.
async function migrateNotifs(url, token, clerkId, accountUuids) {
  const [done] = await kvPipeline(url, token, [['GET', `notifs-migrated:${clerkId}`]]);
  if (done) return;
  const [raw, seenRaw] = await kvPipeline(url, token, [
    ['ZRANGE', `notifs:${clerkId}`, '0', '-1', 'WITHSCORES'],
    ['GET', `notifs-seen:${clerkId}`],
  ]);
  const first = accountUuids[0] || '';
  const list = [];
  if (Array.isArray(raw)) for (let i = 0; i + 1 < raw.length; i += 2) list.push({ m: String(raw[i]), ts: String(raw[i + 1]) });
  if (list.length && !first) return;               // nothing to attach them to yet: try again later
  if (list.length) {
    const cmds = [];
    const targets = new Set(accountUuids);
    list.forEach(x => {
      let n = null; try { n = JSON.parse(x.m); } catch {}
      const u = n && HEX32.test(String(n.profileUuid || '')) ? String(n.profileUuid) : first;
      targets.add(u);
      cmds.push(['ZADD', `notifs-mc:${u}`, x.ts, x.m]);
    });
    targets.forEach(u => {
      cmds.push(['ZREMRANGEBYRANK', `notifs-mc:${u}`, '0', '-51']);
      if (seenRaw) cmds.push(['SET', `notifs-seen-mc:${u}`, String(seenRaw), 'NX']);   // keep "already seen" as it was
    });
    cmds.push(['DEL', `notifs:${clerkId}`], ['DEL', `notifs-seen:${clerkId}`]);
    const res = await kvPipeline(url, token, cmds);
    if (!Array.isArray(res) || res[res.length - 1] === null) return;   // write failed: leave the old inbox alone, retry later
  }
  await kvPipeline(url, token, [['SET', `notifs-migrated:${clerkId}`, '1']]);
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const url   = process.env.UPSTASH_REDIS_REST_URL   || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

  // ── POST — toggle follow ───────────────────────────────────────────────────
  if (req.method === 'POST') {
    const { targetUuid, mcUuid } = req.body || {};
    const clerkUserId = await authUser(req); // verified; a clerkUserId in the body is ignored
    if (!clerkUserId) return unauthorized(res);
    if (!targetUuid) return res.status(400).json({ error: 'targetUuid required' });
    if (!url || !token) return res.status(500).json({ error: 'KV not configured' });

    const cleanTarget = targetUuid.replace(/-/g, '').toLowerCase();
    const cleanMcUuid = (mcUuid || '').replace(/-/g, '').toLowerCase();

    // Resolve the follower's Minecraft name server-side from their linked accounts.
    // This ensures notifications always show the MC username, never the Clerk account name.
    let mcName = 'Unknown';
    let resolvedMcUuid = cleanMcUuid;
    try {
      const [userMcRaw] = await kvPipeline(url, token, [['GET', `user-minecraft:${clerkUserId}`]]);
      if (userMcRaw) {
        const parsed   = JSON.parse(userMcRaw);
        const accounts = Array.isArray(parsed) ? parsed : [parsed];
        // Prefer the account matching the active mcUuid; fall back to first linked account
        const acc = (cleanMcUuid && accounts.find(a => a.minecraftUuid === cleanMcUuid))
                    || accounts[0];
        if (acc) {
          mcName        = acc.minecraftName || mcName;
          resolvedMcUuid = acc.minecraftUuid || resolvedMcUuid;
        }
      }
    } catch {}

    // Require a claimed Minecraft profile — prevents "Unknown" follower entries.
    // If the follower has no linked MC account, resolvedMcUuid will still be ''.
    if (!resolvedMcUuid) {
      return res.status(403).json({
        error:   'claimed_required',
        message: 'You must claim a Minecraft profile before following players.',
      });
    }

    // Prevent self-follows
    if (resolvedMcUuid === cleanTarget) {
      return res.status(400).json({ error: 'self_follow', message: 'You cannot follow yourself.' });
    }

    await ensureMigrated(url, token, clerkUserId);
    const [score] = await kvPipeline(url, token, [
      ['ZSCORE', `following-mc:${resolvedMcUuid}`, cleanTarget],
    ]);
    const isFollowing = score !== null;
    const now = Date.now();

    if (isFollowing) {
      // Unfollow
      await kvPipeline(url, token, [
        ['ZREM', `following-mc:${resolvedMcUuid}`, cleanTarget],
        ['ZREM', `followers:${cleanTarget}`, resolvedMcUuid],
        ['DEL',  `follower-display:${cleanTarget}:${resolvedMcUuid}`],
      ]);
    } else {
      // Follow
      const displayInfo = JSON.stringify({ name: mcName, mcUuid: resolvedMcUuid });
      await kvPipeline(url, token, [
        ['ZADD', `following-mc:${resolvedMcUuid}`, String(now), cleanTarget],
        ['ZADD', `followers:${cleanTarget}`, String(now), resolvedMcUuid],
        ['SET',  `follower-display:${cleanTarget}:${resolvedMcUuid}`, displayInfo],
      ]);

      // Create notification for profile owner (fire-and-forget, don't block response)
      try {
        const [claimRaw] = await kvPipeline(url, token, [['GET', `claimed:${cleanTarget}`]]);
        if (claimRaw) {
          const claim = JSON.parse(claimRaw);
          const ownerClerkId = claim && claim.clerkUserId;
          // Don't notify if following your own claimed profile
          if (ownerClerkId && ownerClerkId !== clerkUserId) {
            const notif = JSON.stringify({
              type:        'new_follower',
              fromName:    mcName,
              fromMcUuid:  resolvedMcUuid,
              profileUuid: cleanTarget,
              ts:          now,
            });
            await kvPipeline(url, token, [
              ['ZADD',             `notifs-mc:${cleanTarget}`, String(now), notif],
              ['ZREMRANGEBYRANK',  `notifs-mc:${cleanTarget}`, '0', '-51'],  // keep last 50
            ]);
          }
        }
      } catch {}
    }

    const [count] = await kvPipeline(url, token, [['ZCARD', `followers:${cleanTarget}`]]);
    return res.status(200).json({ following: !isFollowing, followersCount: parseInt(count) || 0 });
  }

  // ── GET — route by action param ────────────────────────────────────────────
  if (req.method !== 'GET') return res.status(405).end();

  const { action } = req.query;

  // action=status
  if (action === 'status') {
    const { targetUuid } = req.query;
    const clerkUserId = await authUser(req); // optional
    if (!targetUuid) return res.status(400).json({ error: 'targetUuid required' });
    const cleanTarget = targetUuid.replace(/-/g, '').toLowerCase();
    if (!url || !token) return res.status(200).json({ following: false, followersCount: 0, followingCount: 0 });

    const [followersRaw, claimRaw] = await kvPipeline(url, token, [
      ['ZCARD', `followers:${cleanTarget}`],
      ['GET',   `claimed:${cleanTarget}`],
    ]);
    const followersCount = parseInt(followersRaw) || 0;

    // Is the VIEWER'S active Minecraft account following this profile? (?mcUuid= is the account they have selected)
    let isFollowing = false;
    if (clerkUserId) {
      await ensureMigrated(url, token, clerkUserId);
      const [userMcRaw] = await kvPipeline(url, token, [['GET', `user-minecraft:${clerkUserId}`]]);
      let accounts = [];
      try { const p = userMcRaw ? JSON.parse(userMcRaw) : []; accounts = Array.isArray(p) ? p : [p]; } catch {}
      const want = String(req.query.mcUuid || '').replace(/-/g, '').toLowerCase();
      const acc = accounts.find(a => String(a.minecraftUuid || '').replace(/-/g, '').toLowerCase() === want) || accounts[0];
      if (acc && acc.minecraftUuid) {
        const [s] = await kvPipeline(url, token, [['ZSCORE', `following-mc:${String(acc.minecraftUuid).replace(/-/g, '').toLowerCase()}`, cleanTarget]]);
        isFollowing = s !== null;
      }
    }

    // How many accounts THIS profile's account follows
    let followingCount = 0;
    if (claimRaw) {
      try {
        const claim = JSON.parse(claimRaw);
        if (claim && claim.clerkUserId) {
          await ensureMigrated(url, token, claim.clerkUserId);
          const [fCount] = await kvPipeline(url, token, [['ZCARD', `following-mc:${cleanTarget}`]]);
          followingCount = parseInt(fCount) || 0;
        }
      } catch {}
    }

    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ following: isFollowing, followersCount, followingCount });
  }

  // action=following
  if (action === 'following') {
    const { uuid: profileUuid } = req.query;
    if (!profileUuid) return res.status(400).json({ error: 'uuid required' });
    if (!url || !token) return res.status(200).json({ following: [] });
    const cleanProfile = String(profileUuid).replace(/-/g, '').toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(cleanProfile)) return res.status(400).json({ error: 'invalid uuid' });
    // the profile's owner is whoever claimed it; their account id never leaves the server
    const [ownerClaimRaw] = await kvPipeline(url, token, [['GET', `claimed:${cleanProfile}`]]);
    let clerkUserId = null;
    try { clerkUserId = ownerClaimRaw ? JSON.parse(ownerClaimRaw).clerkUserId : null; } catch {}
    if (!clerkUserId) return res.status(200).json({ following: [] });

    await ensureMigrated(url, token, clerkUserId);
    const limit = Math.min(parseInt(req.query.limit) || 50, 100);
    const [uuids] = await kvPipeline(url, token, [
      ['ZREVRANGE', `following-mc:${cleanProfile}`, '0', String(limit - 1)],
    ]);
    if (!Array.isArray(uuids) || !uuids.length) return res.status(200).json({ following: [] });

    const names = await kvPipeline(url, token, uuids.map(u => ['GET', `pname:${u}`]));
    const following = uuids.map((uuid, i) => ({ uuid, name: names[i] || uuid.slice(0, 8) }));
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ following });
  }

  // action=followers
  // Current, correctly-spelled Minecraft names for a list of UUIDs. The names saved with a follow or a
  // notification are snapshots (they can be stale or mis-cased), so lists prefer these.
  async function currentNames(uuids) {
    const ids = uuids.map(u => String(u || '').replace(/-/g, '').toLowerCase());
    if (!ids.length) return [];
    const res = await kvPipeline(url, token, [
      ...ids.map(u => ['GET', `pname:${u}`]),
      ...ids.map(u => ['GET', `tex:${u}`]),
    ]);
    return ids.map((u, i) => {
      if (!/^[0-9a-f]{32}$/.test(u)) return null;
      if (typeof res[i] === 'string' && res[i]) return res[i];
      try { const t = JSON.parse(res[ids.length + i]); if (t && t.name) return String(t.name); } catch {}
      return null;
    });
  }

  if (action === 'followers') {
    const { uuid } = req.query;
    if (!uuid) return res.status(400).json({ error: 'uuid required' });
    if (!url || !token) return res.status(200).json({ followers: [] });

    const cleanUuid = uuid.replace(/-/g, '').toLowerCase();
    const limit = Math.min(parseInt(req.query.limit) || 50, 100);

    const [clerkIds] = await kvPipeline(url, token, [
      ['ZREVRANGE', `followers:${cleanUuid}`, '0', String(limit - 1)],
    ]);
    if (!Array.isArray(clerkIds) || !clerkIds.length) return res.status(200).json({ followers: [] });

    const displayResults = await kvPipeline(url, token,
      clerkIds.map(id => ['GET', `follower-display:${cleanUuid}:${id}`])
    );
    const followers = clerkIds.map((followerId, i) => {
      let name = 'Unknown', mcUuid = '';
      try {
        const parsed = displayResults[i] ? JSON.parse(displayResults[i]) : null;
        if (parsed) { name = parsed.name || name; mcUuid = parsed.mcUuid || ''; }
      } catch {}
      return { name, mcUuid }; // the follower's account id stays private
    });
    const fresh = await currentNames(followers.map(f => f.mcUuid));
    followers.forEach((f, i) => { if (fresh[i]) f.name = fresh[i]; });

    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ followers });
  }

  // action=notifications
  if (action === 'notifications') {
    const clerkUserId = await authUser(req);
    if (!clerkUserId) return unauthorized(res);
    if (!url || !token) return res.status(200).json({ notifications: [], unseenCount: 0 });

    const acct = await activeAccount(url, token, clerkUserId, req.query.mcUuid);
    if (!acct.uuid) return res.status(200).json({ notifications: [], unseenCount: 0 });
    await migrateNotifs(url, token, clerkUserId, acct.accounts);
    const [members, seenRaw] = await kvPipeline(url, token, [
      ['ZREVRANGE', `notifs-mc:${acct.uuid}`, '0', '19'],
      ['GET',       `notifs-seen-mc:${acct.uuid}`],
    ]);
    const seenTs = parseInt(seenRaw) || 0;
    const notifications = [];
    let unseenCount = 0;

    if (Array.isArray(members)) {
      for (const m of members) {
        try {
          const n = JSON.parse(m);
          const seen = n.ts <= seenTs;
          if (!seen) unseenCount++;
          notifications.push({ ...n, seen });
        } catch {}
      }
    }

    const freshFrom = await currentNames(notifications.map(n => n.fromMcUuid));
    notifications.forEach((n, i) => { if (freshFrom[i]) n.fromName = freshFrom[i]; });

    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ notifications, unseenCount });
  }

  // action=mark-seen
  if (action === 'mark-seen') {
    const clerkUserId = await authUser(req);
    if (!clerkUserId) return unauthorized(res);
    if (url && token) {
      const acct = await activeAccount(url, token, clerkUserId, req.query.mcUuid);
      if (acct.uuid) {
        await migrateNotifs(url, token, clerkUserId, acct.accounts);
        await kvPipeline(url, token, [['SET', `notifs-seen-mc:${acct.uuid}`, String(Date.now())]]);
      }
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ ok: true });
  }

  return res.status(400).json({ error: 'invalid action' });
};
