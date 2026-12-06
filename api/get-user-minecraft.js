// Returns the Minecraft profile linked to a Clerk user account.
//
// GET /api/get-user-minecraft   (Authorization: Bearer <Clerk session token>)
// Returns: { linked: false }
//       or { linked: true, accounts: [{ minecraftUuid, minecraftName, ... }] }
//
// Every page calls this once for a signed-in visitor, so it is also where the 🎄2026 Christmas badge is
// handed out: while the Christmas theme is on (and it is 2026), any signed-in visit earns the badge.
//   badge-xmas26-user:{clerkId} = '1'  → this account has earned it (works even before they claim a profile)
//   badge-xmas26:{uuid}         = '1' has it · 'x' an admin took it away (never re-awarded)
// Awards use SET … NX so they never overwrite an admin's removal.

const { authUser, unauthorized } = require('../lib/auth');
const { xmasBadgeOpen } = require('../lib/holiday');

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');

  // Identity comes from the verified token. A ?clerkUserId= in the URL is ignored, so nobody can
  // read someone else's linked Minecraft accounts by guessing or scraping an account id.
  const clerkUserId = await authUser(req);
  if (!clerkUserId) return unauthorized(res);

  const url   = process.env.UPSTASH_REDIS_REST_URL   || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (!url || !token) return res.status(200).json({ linked: false });

  async function pipeline(cmds) {
    const r = await fetch(`${url}/pipeline`, {
      method:  'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body:    JSON.stringify(cmds),
      signal:  AbortSignal.timeout(5000),
    });
    if (!r.ok) return null;
    const data = await r.json();
    return Array.isArray(data) ? data.map(d => (d ? d.result : null)) : null;
  }

  try {
    const first = await pipeline([
      ['GET', `user-minecraft:${clerkUserId}`],
      ['GET', 'site-holiday'],
      ['GET', 'site-holiday-cfg'],
      ['GET', `badge-xmas26-user:${clerkUserId}`],
      ['GET', 'badge-xmas26-off'],
    ]);
    if (!first) return res.status(200).json({ linked: false });
    const [stored, holLegacy, holCfg, earned, badgeOff] = first;

    let accounts = [];
    if (stored) {
      try { const parsed = JSON.parse(stored); accounts = Array.isArray(parsed) ? parsed : [parsed]; } catch { accounts = []; }
    }

    // 🎄2026 badge. Never lets a failure here break the page.
    try {
      // Admin master switch: when off, nobody NEW earns it (people who already earned it still get it on their accounts)
      const open = badgeOff !== '1' && xmasBadgeOpen(holLegacy, holCfg);
      if (open || earned === '1') {
        const cmds = [];
        if (open && earned !== '1') cmds.push(['SET', `badge-xmas26-user:${clerkUserId}`, '1', 'NX']);
        // Already earned (maybe before they claimed a profile): carry it onto every linked account
        for (const a of accounts) {
          const u = String(a && a.minecraftUuid || '').replace(/-/g, '').toLowerCase();
          if (/^[0-9a-f]{32}$/.test(u)) cmds.push(['SET', `badge-xmas26:${u}`, '1', 'NX']);
        }
        if (cmds.length) await pipeline(cmds);
      }
    } catch {}

    if (!accounts.length) return res.status(200).json({ linked: false });
    res.setHeader('Cache-Control', 'private, no-store'); // per-user data: never shared by a CDN
    return res.status(200).json({ linked: true, accounts });
  } catch {
    return res.status(200).json({ linked: false });
  }
};
