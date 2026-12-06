// Shared holiday helpers (used by api/player-textures.js and api/get-user-minecraft.js).
// Holiday themes that admins can switch on (must match THEMES in /holiday.js)
const HOLIDAY_THEMES = ['christmas', 'halloween'];

// Holiday schedules repeat every year. KV 'site-holiday-cfg' = { christmas: { mode, start, end } }
//   mode 'auto' → on only between start and end (MM-DD, may wrap past New Year, e.g. 12-15 → 01-05)
//   mode 'on'   → always on, mode 'off' → always off (manual overrides)
// A theme with no entry falls back to the older 'site-holiday' key (manual on).
// "Today" is read in this time zone so the switch happens at the same midnight for everyone.
const HOLIDAY_TZ = 'America/New_York';
const MD_RE = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MD_MAX = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
function validMD(s) { const m = MD_RE.exec(s); return !!m && Number(m[2]) <= MD_MAX[Number(m[1]) - 1]; }
function todayMD(now) {
  try {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone: HOLIDAY_TZ, month: '2-digit', day: '2-digit' }).formatToParts(now || new Date());
    return p.find(x => x.type === 'month').value + '-' + p.find(x => x.type === 'day').value;
  } catch { const d = now || new Date(); return String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0'); }
}
function inWindow(today, start, end) {
  if (!validMD(start) || !validMD(end)) return false;
  return start <= end ? (today >= start && today <= end) : (today >= start || today <= end);
}
function parseHolidayCfg(raw) {
  let cfg = raw;
  if (typeof raw === 'string') { try { cfg = JSON.parse(raw); } catch { cfg = null; } }
  const out = {};
  if (cfg && typeof cfg === 'object') for (const t of HOLIDAY_THEMES) {
    const c = cfg[t];
    if (!c || typeof c !== 'object') continue;
    out[t] = {
      mode: ['auto', 'on', 'off'].includes(c.mode) ? c.mode : 'auto',
      start: validMD(c.start) ? c.start : '',
      end: validMD(c.end) ? c.end : '',
    };
  }
  return out;
}
function activeHoliday(cfg, legacy, now) {
  const today = todayMD(now);
  for (const t of HOLIDAY_THEMES) {
    const c = cfg[t];
    if (c) { if (c.mode === 'on' || (c.mode === 'auto' && inWindow(today, c.start, c.end))) return t; }
    else if (legacy === t) return t;
  }
  return null;
}

// 2026 Christmas profile badge: handed out to signed-in visitors while the Christmas theme is on, only during 2026.
const XMAS_BADGE_YEAR = 2026;
function etYear(now) {
  try { return Number(new Intl.DateTimeFormat('en-CA', { timeZone: HOLIDAY_TZ, year: 'numeric' }).format(now || new Date())); }
  catch { return (now || new Date()).getUTCFullYear(); }
}
function xmasBadgeOpen(legacy, rawCfg, now) {
  return activeHoliday(parseHolidayCfg(rawCfg), legacy, now) === 'christmas' && etYear(now) === XMAS_BADGE_YEAR;
}

module.exports = { HOLIDAY_THEMES, validMD, todayMD, inWindow, parseHolidayCfg, activeHoliday, xmasBadgeOpen, XMAS_BADGE_YEAR };
