// Vercel serverless function — returns players known to wear a specific cape.
//
// Query params:
//   ?hash=  Mojang texture hash (the hex part after /texture/ in the URL)
//
// KV schema used:
//   cw:{hash}          — sorted set; member = UUID (no dashes), score = last-seen ms.
//                        Only the 50 most recently seen are kept, so on popular capes
//                        anyone not looked up lately drops out of it.
//   claimed-profiles   — sorted set of claimed profile UUIDs (no dashes)
//   cph:{uuid}         — sorted set; a player's cape history (member = texture URL)
//   pname:{uuid}       — string; player display name
//   tex:{uuid}         — JSON; last known textures, includes `name`
//   perk-vip:{uuid}    — '1' if VIP
//
// Claimed players who own the cape (it's in their cape history) are always
// included and listed first, even if they've dropped out of cw:{hash}.

const MAX_CLAIMED = 1000;

function dashed(u) {
  return `${u.slice(0, 8)}-${u.slice(8, 12)}-${u.slice(12, 16)}-${u.slice(16, 20)}-${u.slice(20)}`;
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');

  const { hash } = req.query;
  if (!hash || !/^[0-9a-f]{32,128}$/i.test(hash)) {
    return res.status(400).json({ error: 'Valid hash query param required' });
  }

  const url   = process.env.UPSTASH_REDIS_REST_URL   || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (!url || !token) {
    return res.status(200).json({ wearers: [] });
  }

  const pipeline = async (commands) => {
    const r = await fetch(`${url}/pipeline`, {
      method:  'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body:    JSON.stringify(commands),
      signal:  AbortSignal.timeout(5000),
    });
    if (!r.ok) throw new Error('kv ' + r.status);
    const data = await r.json();
    return Array.isArray(data) ? data.map(x => (x ? x.result : null)) : [];
  };

  try {
    // Recently seen wearers (up to 50) + every claimed profile
    const [recentRaw, claimedRaw] = await pipeline([
      ['ZREVRANGE', `cw:${hash}`, 0, 49],
      ['ZREVRANGE', 'claimed-profiles', 0, MAX_CLAIMED - 1],
    ]);
    const recent  = (Array.isArray(recentRaw)  ? recentRaw  : []).map(u => String(u).replace(/-/g, '').toLowerCase());
    const claimed = (Array.isArray(claimedRaw) ? claimedRaw : []).map(u => String(u).replace(/-/g, '').toLowerCase())
      .filter(u => /^[0-9a-f]{32}$/.test(u));

    // Which claimed players have this cape in their history? Mojang hands out
    // http:// texture URLs; older entries may be https:// or under a dashed key.
    const urls = [`http://textures.minecraft.net/texture/${hash}`, `https://textures.minecraft.net/texture/${hash}`];
    const PER = 5;
    const checks = claimed.length ? await pipeline(claimed.flatMap(u => [
      ['ZSCORE', `cph:${u}`, urls[0]],
      ['ZSCORE', `cph:${u}`, urls[1]],
      ['ZSCORE', `cph:${dashed(u)}`, urls[0]],
      ['ZSCORE', `cph:${dashed(u)}`, urls[1]],
      ['ZSCORE', `cw:${hash}`, u],
    ])) : [];
    const claimedOwners = claimed.filter((u, i) => checks.slice(i * PER, i * PER + PER).some(v => v !== null && v !== undefined));
    const claimedSet = new Set(claimedOwners);

    const uuids = [...claimedOwners, ...recent.filter(u => !claimedSet.has(u))];
    if (uuids.length === 0) {
      res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=30');
      return res.status(200).json({ wearers: [] });
    }

    // Display names (pname, falling back to the texture cache) + VIP flags
    const n = uuids.length;
    const batch = await pipeline([
      ...uuids.map(u => ['GET', `pname:${u}`]),
      ...uuids.map(u => ['GET', `tex:${u}`]),
      ...uuids.map(u => ['GET', `perk-vip:${u}`]),
      ...uuids.map(u => ['GET', `profile-settings:${u}`]),
    ]);

    let wearers = uuids.map((u, i) => {
      let name = batch[i] ? String(batch[i]) : null;
      if (!name && batch[n + i]) {
        try { const t = JSON.parse(batch[n + i]); if (t && t.name) name = String(t.name); } catch {}
      }
      // A player can hide their VIP badge from the Inventory page
      let vipHidden = false;
      try { const st = batch[3 * n + i] ? JSON.parse(batch[3 * n + i]) : null; vipHidden = !!(st && st.hiddenBadges && st.hiddenBadges.vip); } catch {}
      return { uuid: u, name, vip: batch[2 * n + i] === '1' && !vipHidden, claimed: claimedSet.has(u) };
    });

    // Only include players whose name we have on record
    wearers = wearers.filter(w => w.name);

    // Claimed first, then VIPs, then most-recently-seen (stable sort keeps that order)
    wearers.sort((a, b) => (b.claimed - a.claimed) || (b.vip - a.vip));

    res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=30');
    return res.status(200).json({ wearers });

  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
