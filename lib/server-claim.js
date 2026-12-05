// Profile claiming through the CapeSearch Minecraft server (play.capesearch.net).
//
// The server runs in online mode, so Mojang has already authenticated whoever is in-game: if a
// player types /claim <code> there, they really are that Minecraft account. The website hands out
// one-time codes; the CapeSearchClaim plugin sends them back with the player's name.
//
//   POST /api/claim?action=code-start   (Clerk-authenticated)
//        body { expectUuid, expectName } -> { code, expiresIn, server }
//   POST /api/verify-claim              (plugin; vercel.json rewrites it to action=verify-plugin)
//        body { code, minecraftName, secret } -> { ok, chat }   `chat` is shown to the player in-game
//
// Safety properties:
//   * the code is created for the VERIFIED Clerk user (never a request field) and one profile
//   * single use, expires after 10 minutes, one active code per user (a new one replaces it)
//   * 8 characters from a 31-symbol alphabet (~8.5e11 combinations), created with a CSPRNG
//   * only the plugin can redeem codes: it must present CLAIM_PLUGIN_SECRET (constant-time compare);
//     with no secret configured, redeeming is switched off
//   * the in-game account must be the account the code was made for (checked by name, then by UUID
//     through Mojang if the name differs, e.g. after a recent name change)
//   * everything is rate-limited

const crypto = require('crypto');
const { verifyClerkJwt, writeClaim, rateLimited } = require('./microsoft-claim');

const CODE_TTL_S = 600;
const CODE_LEN = 8;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L: easy to read and type
const SERVER_ADDRESS = 'play.capesearch.net';
const FETCH_TIMEOUT = 5000;

function newCode() {
  const bytes = crypto.randomBytes(CODE_LEN * 2);
  let out = '';
  for (let i = 0; out.length < CODE_LEN && i < bytes.length; i++) {
    // rejection sampling keeps every symbol equally likely
    if (bytes[i] < 256 - (256 % ALPHABET.length)) out += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return out.length === CODE_LEN ? out : newCode();
}

function normaliseCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 32);
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

async function fetchJson(url) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'CapeSearch/1.0' }, signal: AbortSignal.timeout(FETCH_TIMEOUT) });
    if (r.status === 204 || r.status === 404) return { status: 'none' };
    if (!r.ok) return { status: 'error' };
    return { status: 'ok', data: await r.json() };
  } catch { return { status: 'error' }; }
}

// Current name for a UUID (null if Mojang is unavailable)
async function currentName(uuid) {
  const r = await fetchJson(`https://sessionserver.mojang.com/session/minecraft/profile/${uuid}`);
  return r.status === 'ok' && r.data && r.data.name ? String(r.data.name) : null;
}

// UUID for a name ('none' if no such player, null if Mojang is unavailable)
async function uuidForName(name) {
  const r = await fetchJson(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(name)}`);
  if (r.status === 'none') return 'none';
  return r.status === 'ok' && r.data && r.data.id ? String(r.data.id).toLowerCase() : null;
}

// ── POST /api/claim?action=code-start ─────────────────────────────────────────
async function start(req, res, { kv }) {
  res.removeHeader && res.removeHeader('Access-Control-Allow-Origin'); // same-origin only
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).end();
  if (await rateLimited(kv, req, 'code-start', 30, 600)) return res.status(429).json({ error: 'Too many attempts. Please wait a few minutes.' });

  const clerkUserId = await verifyClerkJwt(req.headers.authorization);
  if (!clerkUserId) return res.status(401).json({ error: 'Please sign in first.' });
  if (await rateLimited(kv, { headers: { 'x-forwarded-for': 'u:' + clerkUserId } }, 'code-start-user', 10, 600)) {
    return res.status(429).json({ error: 'Too many codes requested. Please wait a few minutes.' });
  }

  const { expectUuid, expectName } = req.body || {};
  const uuid = String(expectUuid || '').replace(/-/g, '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(uuid)) return res.status(400).json({ error: 'Invalid UUID' });
  if (!/^[A-Za-z0-9_]{1,16}$/.test(String(expectName || ''))) return res.status(400).json({ error: 'Invalid name' });

  // Use the account's real current name when Mojang answers (the page could show an old one)
  const name = (await currentName(uuid)) || String(expectName);

  const code = newCode();
  const [prevCode] = await kv([['GET', `claimcode-user:${clerkUserId}`]]);
  const cmds = [];
  if (prevCode) cmds.push(['DEL', `claimcode:${prevCode}`]); // one active code per user
  cmds.push(
    ['SET', `claimcode:${code}`, JSON.stringify({ clerkUserId, uuid, name, createdAt: Date.now() }), 'EX', String(CODE_TTL_S)],
    ['SET', `claimcode-user:${clerkUserId}`, code, 'EX', String(CODE_TTL_S)],
  );
  await kv(cmds);
  return res.status(200).json({ code, expiresIn: CODE_TTL_S, server: SERVER_ADDRESS, name });
}

// ── POST /api/verify-claim  (from the CapeSearchClaim plugin) ─────────────────
async function verifyFromPlugin(req, res, { kv }) {
  res.setHeader('Cache-Control', 'no-store');
  const reply = (status, ok, chat) => res.status(status).json({ ok, chat });
  if (req.method !== 'POST') return reply(405, false, '§cWrong request.');

  const expected = process.env.CLAIM_PLUGIN_SECRET;
  if (!expected || expected.length < 24) return reply(503, false, '§cClaiming is switched off right now. Please try again later.');

  const { code: rawCode, minecraftName, secret } = req.body || {};
  if (!secret || !safeEqual(secret, expected)) return reply(403, false, '§cThis server is not allowed to verify claims.');
  if (await rateLimited(kv, req, 'verify-plugin', 300, 60)) return reply(429, false, '§cToo many claims at once. Try again in a minute.');

  const name = String(minecraftName || '');
  if (!/^[A-Za-z0-9_]{1,16}$/.test(name)) return reply(400, false, '§cInvalid player name.');
  // limits code guessing from a single in-game account
  if (await rateLimited(kv, { headers: { 'x-forwarded-for': 'p:' + name.toLowerCase() } }, 'verify-player', 8, 600)) {
    return reply(429, false, '§cToo many tries. Wait a few minutes, then get a new code on §bcapesearch.net§c.');
  }

  const code = normaliseCode(rawCode);
  if (code.length !== CODE_LEN) return reply(200, false, '§cThat code doesn’t look right. Codes are §f8 characters§c, e.g. §f/claim ABCD2345');

  const [raw] = await kv([['GET', `claimcode:${code}`]]);
  let entry = null;
  try { entry = raw ? JSON.parse(raw) : null; } catch { entry = null; }
  if (!entry || !entry.uuid || !entry.clerkUserId) {
    return reply(200, false, '§cThat code is invalid or has expired. §7Get a new one on your profile page at §bcapesearch.net');
  }

  // The player in-game must be the account the code was made for
  let match = entry.name && entry.name.toLowerCase() === name.toLowerCase();
  if (!match) {
    const playerUuid = await uuidForName(name);
    if (playerUuid === null) return reply(200, false, '§cCouldn’t reach Mojang to check your account. Please try again in a moment.');
    match = playerUuid === entry.uuid;
  }
  if (!match) {
    return reply(200, false, `§cThis code is for §f${entry.name || 'another account'}§c, but you’re playing as §f${name}§c. Join with that account, or get a code on your own profile.`);
  }

  // Consume first so a code can never be used twice, then write the claim
  await kv([['DEL', `claimcode:${code}`], ['DEL', `claimcode-user:${entry.clerkUserId}`]]);
  try {
    await writeClaim(kv, { clerkUserId: entry.clerkUserId, uuid: entry.uuid, name, method: 'server' });
  } catch {
    return reply(200, false, '§cSomething went wrong saving your claim. Please get a new code and try again.');
  }
  return reply(200, true, `§a✔ Profile claimed! §7${name} is now linked to your CapeSearch account. §fGo back to §bcapesearch.net§f — it updates by itself.`);
}

module.exports = { start, verifyFromPlugin, _internal: { newCode, normaliseCode, CODE_LEN, ALPHABET } };
