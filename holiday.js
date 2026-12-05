// CapeSearch holiday themes.
//
// Loaded on every public page. Asks the server which theme is active (admins/owners switch it in the
// admin panel → Holidays) and, if one is, decorates the page. Turning it off removes everything.
//
//   GET /api/player-textures?action=get-holiday  →  { theme: 'christmas' | null }
//
// Preview without switching it on for everyone: add ?holiday=christmas to any page URL (?holiday=off to hide).
// Visitors can turn the falling snow off with the ❄ button; that choice is remembered (localStorage cs-snow).
(function () {
  'use strict';
  var CACHE_KEY = 'cs-holiday';
  var active = null;      // name of the theme currently applied
  var cleanup = null;     // function that removes it

  // ── Christmas ───────────────────────────────────────────────────────────────
  var CHRISTMAS_CSS = [
    /* lights hang from the bottom of the nav bar, over the top of the page header */
    /* above page headers/banners, below the nav bar (99) and pop-ups (500) */
    '.hol-lights-wrap{position:relative;height:0;z-index:98;pointer-events:none}',
    '.hol-lights{position:absolute;top:0;left:0;right:0;height:78px;margin:0;padding:14px 0 0;list-style:none;white-space:nowrap;overflow:hidden;text-align:center;pointer-events:none}',
    '.hol-lights li{position:relative;display:inline-block;width:11px;height:24px;margin:0 22px;border-radius:50%;background:var(--c);box-shadow:0 4px 22px 3px var(--c);animation:holflash 1.2s ease-in-out infinite alternate;animation-delay:var(--d)}',
    '.hol-lights li:nth-child(odd){transform:translateY(5px) rotate(-8deg)}',
    '.hol-lights li:nth-child(even){transform:translateY(12px) rotate(7deg)}',
    '.hol-lights li::before{content:"";position:absolute;top:-6px;left:1px;width:9px;height:9px;border-radius:3px;background:#2f5a3f;box-shadow:inset 0 -2px 0 rgba(0,0,0,.35)}',
    '.hol-lights li::after{content:"";position:absolute;top:-17px;left:6px;width:55px;height:19px;border-bottom:2px solid #2f5a3f;border-radius:50%}',
    '.hol-lights li:last-child::after{display:none}',
    '@keyframes holflash{0%{opacity:1;filter:brightness(1.15)}100%{opacity:.35;box-shadow:0 4px 10px 0 var(--c);filter:brightness(.8)}}',
    /* make room for the lights at the top of the page header (border keeps the header background) */
    'html.hol-xmas .hero{position:relative;border-top:30px solid transparent}',
    'html.hol-xmas .phdr{position:relative;border-top:44px solid transparent}',
    /* snowbank along the bottom of the page header */
    '.hol-snowbank{position:absolute;left:0;bottom:-1px;width:100%;height:30px;display:block;pointer-events:none;z-index:1}',
    /* greeting on the home page */
    '.hol-greet{display:inline-flex;align-items:center;gap:.45rem;background:rgba(239,68,68,.12);border:1px solid rgba(239,68,68,.35);color:#fca5a5;border-radius:999px;padding:.25rem .8rem;font-size:.78rem;font-weight:700;margin-bottom:1rem;letter-spacing:.02em}',
    /* snow resting on top of cards */
    'html.hol-xmas .newcape,html.hol-xmas #cgrid .cc,html.hol-xmas #feed,html.hol-xmas #players .pc:first-child,html.hol-xmas .highlights,html.hol-xmas .player-card{position:relative}',
    'html.hol-xmas #feed{overflow:visible}',
    'html.hol-xmas .newcape::before,html.hol-xmas #cgrid .cc::before,html.hol-xmas #feed::before,html.hol-xmas #players .pc:first-child::before,html.hol-xmas .highlights::before,html.hol-xmas .player-card::before{' +
      'content:"";position:absolute;top:-4px;left:6px;right:6px;height:12px;z-index:3;pointer-events:none;' +
      'background:linear-gradient(#f8fafc,#e8f1fb) 0 0/100% 6px no-repeat,' +
      'radial-gradient(ellipse 7px 5px at 50% 0,#e8f1fb 98%,transparent) 0 5px/23px 7px repeat-x,' +
      'radial-gradient(ellipse 4px 4px at 30% 0,#e8f1fb 98%,transparent) 9px 5px/37px 6px repeat-x;' +
      'border-radius:7px 7px 2px 2px;filter:drop-shadow(0 2px 2px rgba(0,0,0,.3))}',
    /* cards that clip their contents get the snow just inside the top edge */
    'html[data-hol-page="capes"] #cgrid .cc::before,html.hol-xmas .player-card::before{top:0;left:0;right:0;border-radius:var(--rad2,12px) var(--rad2,12px) 2px 2px}',
    'html.hol-xmas #feed > .fi:first-child{border-radius:var(--rad2,12px) var(--rad2,12px) 0 0}',
    /* candy-cane accents */
    'html.hol-xmas .sec-title .ic{color:#f87171}',
    'html.hol-xmas .tab.on{background:rgba(239,68,68,.12);border-color:#f87171;color:#fca5a5}',
    'html.hol-xmas .pill-new{background:linear-gradient(90deg,#ef4444,#f87171)!important;color:#fff!important}',
    /* falling snow + visitor toggle */
    '#hol-snow{position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:150}',
    '.hol-toggle{position:fixed;right:14px;bottom:14px;z-index:200;background:var(--card,#182030);border:1px solid var(--bdr2,#2d3f5e);color:var(--txt,#f1f5f9);border-radius:999px;padding:.45rem .85rem;font-size:.8rem;font-weight:700;cursor:pointer;box-shadow:0 6px 18px rgba(0,0,0,.4);font-family:inherit}',
    '.hol-toggle:hover{border-color:#7dd3fc}',
    '@media(prefers-reduced-motion:reduce){.hol-lights li{animation:none}}',
  ].join('\n');

  // Snowbank outline: quadratic mounds [width, controlY]. Peak y = (2*base + 2*control)/4, so with
  // control >= 0 every peak stays inside the box and is never clipped.
  function mounds(H, base, segs) {
    var total = 0, x = 0, d = 'M0 ' + H + ' V' + base;
    segs.forEach(function (s) { total += s[0]; });
    segs.forEach(function (s) {
      var w = s[0] * 1200 / total;
      d += ' Q' + (x + w / 2).toFixed(1) + ' ' + s[1] + ' ' + (x + w).toFixed(1) + ' ' + base;
      x += w;
    });
    return d + ' V' + H + ' Z';
  }
  var SNOWBANK_SVG =
    '<svg class="hol-snowbank" viewBox="0 0 1200 30" preserveAspectRatio="none" aria-hidden="true">' +
    '<path d="' + mounds(30, 20, [[70,4],[95,9],[120,2],[80,8],[110,3],[90,7],[130,1],[85,6],[105,3],[95,8],[120,2]]) + '" fill="#e8f1fb" opacity=".92"/>' +
    '<path d="' + mounds(30, 25, [[110,14],[140,17],[120,12],[150,16],[130,13],[160,17],[120,12],[170,15]]) + '" fill="#ffffff"/>' +
    '</svg>';

  function christmas() {
    var added = [];
    var root = document.documentElement;
    root.classList.add('hol-xmas');
    root.setAttribute('data-hol-page', (location.pathname.replace(/^\/|\.html$/g, '') || 'index').split('/')[0]);

    var style = document.createElement('style');
    style.id = 'hol-style';
    style.textContent = CHRISTMAS_CSS;
    document.head.appendChild(style);
    added.push(style);

    // Lights, just under the nav bar
    var wrap = document.createElement('div');
    wrap.className = 'hol-lights-wrap';
    wrap.innerHTML = '<ul class="hol-lights" aria-hidden="true"></ul>';
    var nav = document.querySelector('nav.nav');
    if (nav && nav.parentNode) nav.parentNode.insertBefore(wrap, nav.nextSibling);
    else document.body.insertBefore(wrap, document.body.firstChild);
    added.push(wrap);
    var ul = wrap.firstChild;
    var COLORS = ['#ef4444', '#22c55e', '#fbbf24', '#60a5fa', '#f472b6', '#f8fafc'];
    function buildLights() {
      var n = Math.ceil(window.innerWidth / 55) + 1, h = '';
      for (var i = 0; i < n; i++) h += '<li style="--c:' + COLORS[i % COLORS.length] + ';--d:' + ((i % 3) * 0.4 + (i % 2) * 0.2).toFixed(1) + 's"></li>';
      ul.innerHTML = h;
    }
    buildLights();

    // Snowbank on the page header; greeting on the home page
    var header = document.querySelector('.hero') || document.querySelector('.phdr');
    var headerPB = null;
    if (header) {
      // extra room at the bottom so the snowbank never covers header content (badges, buttons…)
      headerPB = header.style.paddingBottom;
      var pb = parseFloat(getComputedStyle(header).paddingBottom) || 0;
      header.style.paddingBottom = (pb + 22) + 'px';
      header.insertAdjacentHTML('beforeend', SNOWBANK_SVG);
      added.push(header.lastElementChild);
    }
    var heroWrap = document.querySelector('.hero .wrap');
    if (heroWrap) {
      var greet = document.createElement('div');
      greet.className = 'hol-greet';
      greet.textContent = '🎄 Happy Holidays from CapeSearch';
      heroWrap.insertBefore(greet, heroWrap.firstChild);
      added.push(greet);
    }

    // Falling snow + the visitor's on/off button
    var cv = document.createElement('canvas');
    cv.id = 'hol-snow';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hol-toggle';
    document.body.appendChild(cv);
    document.body.appendChild(btn);
    added.push(cv, btn);

    var ctx = cv.getContext('2d'), flakes = [], W = 0, H = 0, raf = null;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    var on = false;
    function mk(anyY) {
      var r = Math.random() * 2.4 + 0.8;
      return { x: Math.random() * W, y: anyY ? Math.random() * H : -10, r: r, vy: r * 0.35 + 0.25, vx: Math.random() * 0.4 - 0.2, ph: Math.random() * 6.28, o: Math.random() * 0.5 + 0.45 };
    }
    function size() {
      W = window.innerWidth; H = window.innerHeight;
      cv.width = W * dpr; cv.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var want = Math.round(Math.min(160, W / 9));
      while (flakes.length < want) flakes.push(mk(true));
      flakes.length = want;
    }
    function tick() {
      ctx.clearRect(0, 0, W, H);
      for (var i = 0; i < flakes.length; i++) {
        var f = flakes[i];
        f.ph += 0.01; f.y += f.vy; f.x += f.vx + Math.sin(f.ph) * 0.35;
        if (f.y > H + 5 || f.x < -10 || f.x > W + 10) { flakes[i] = mk(false); continue; }
        ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, 6.283);
        ctx.fillStyle = 'rgba(255,255,255,' + f.o + ')'; ctx.fill();
      }
      raf = requestAnimationFrame(tick);
    }
    function setSnow(v, remember) {
      on = v;
      if (remember) { try { localStorage.setItem('cs-snow', v ? 'on' : 'off'); } catch (e) {} }
      btn.textContent = '❄ Snow: ' + (v ? 'on' : 'off');
      if (v && !raf) { size(); tick(); }
      if (!v && raf) { cancelAnimationFrame(raf); raf = null; ctx.clearRect(0, 0, W, H); }
    }
    var saved = null;
    try { saved = localStorage.getItem('cs-snow'); } catch (e) {}
    btn.addEventListener('click', function () { setSnow(!on, true); });
    setSnow(saved ? saved === 'on' : !reduce, false);

    var rt;
    function onResize() {
      clearTimeout(rt);
      rt = setTimeout(function () { buildLights(); if (on) size(); }, 200);
    }
    window.addEventListener('resize', onResize);

    return function remove() {
      if (raf) cancelAnimationFrame(raf);
      raf = null;
      window.removeEventListener('resize', onResize);
      added.forEach(function (el) { if (el && el.parentNode) el.parentNode.removeChild(el); });
      if (header) header.style.paddingBottom = headerPB || '';
      root.classList.remove('hol-xmas');
      root.removeAttribute('data-hol-page');
    };
  }

  var THEMES = { christmas: christmas };

  function apply(theme) {
    theme = THEMES[theme] ? theme : null;
    if (theme === active) return;
    if (cleanup) { cleanup(); cleanup = null; }
    active = theme;
    if (theme) cleanup = THEMES[theme]();
  }

  function start() {
    // ?holiday=christmas / ?holiday=off previews a theme on this page only
    var forced = null;
    try { forced = new URLSearchParams(location.search).get('holiday'); } catch (e) {}
    if (forced) { apply(forced === 'off' ? null : forced); return; }

    // Show the last known theme straight away (no flash), then confirm with the server
    var cached = null;
    try { cached = localStorage.getItem(CACHE_KEY); } catch (e) {}
    if (cached) apply(cached);

    fetch('/api/player-textures?action=get-holiday')
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d) return;                       // server unreachable: keep whatever we have
        var t = d.theme && THEMES[d.theme] ? d.theme : null;
        try { if (t) localStorage.setItem(CACHE_KEY, t); else localStorage.removeItem(CACHE_KEY); } catch (e) {}
        apply(t);
      })
      .catch(function () {});
  }

  // Lets the admin panel switch the theme on its own page instantly after a change
  window.CapeSearchHoliday = { apply: apply, themes: Object.keys(THEMES) };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
