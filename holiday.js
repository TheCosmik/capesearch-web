// CapeSearch holiday themes.
//
// Loaded on every public page. Asks the server which theme is active (admins/owners switch it in the
// admin panel → Holidays) and, if one is, decorates the page. Turning it off removes everything.
//
//   GET /api/player-textures?action=get-holiday  →  { theme: 'christmas' | 'halloween' | null }
//
// Preview without switching it on for everyone: add ?holiday=christmas or ?holiday=halloween to any page URL (?holiday=off to hide).
// Visitors can turn the falling snow / flying bats off with the button in the corner; that choice is remembered (localStorage cs-snow / cs-bats).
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

  // ── Halloween ───────────────────────────────────────────────────────────────
  var HALLOWEEN_CSS = [
    /* string lights under the nav bar (orange / purple / green), same layout as the Christmas lights */
    '.hol-lights-wrap{position:relative;height:0;z-index:98;pointer-events:none}',
    '.hol-lights{position:absolute;top:0;left:0;right:0;height:78px;margin:0;padding:14px 0 0;list-style:none;white-space:nowrap;overflow:hidden;text-align:center;pointer-events:none}',
    '.hol-lights li{position:relative;display:inline-block;width:11px;height:24px;margin:0 22px;border-radius:50%;background:var(--c);box-shadow:0 4px 22px 3px var(--c);animation:holflash 1.6s ease-in-out infinite alternate;animation-delay:var(--d)}',
    '.hol-lights li:nth-child(odd){transform:translateY(5px) rotate(-8deg)}',
    '.hol-lights li:nth-child(even){transform:translateY(12px) rotate(7deg)}',
    '.hol-lights li::before{content:"";position:absolute;top:-6px;left:1px;width:9px;height:9px;border-radius:3px;background:#5b3a8c;box-shadow:inset 0 -2px 0 rgba(0,0,0,.35)}',
    '.hol-lights li::after{content:"";position:absolute;top:-17px;left:6px;width:55px;height:19px;border-bottom:2px solid #5b3a8c;border-radius:50%}',
    '.hol-lights li:last-child::after{display:none}',
    '@keyframes holflash{0%{opacity:1;filter:brightness(1.15)}100%{opacity:.35;box-shadow:0 4px 10px 0 var(--c);filter:brightness(.8)}}',
    'html.hol-hween .hero{position:relative;border-top:30px solid transparent}',
    'html.hol-hween .phdr{position:relative;border-top:44px solid transparent}',
    /* cobwebs in the top corners and a spider on a thread */
    '.hw-web{position:absolute;top:0;left:0;width:118px;height:118px;opacity:.55;pointer-events:none}',
    '.hw-web.r{left:auto;right:0;transform:scaleX(-1)}',
    '.hw-spider{position:absolute;top:0;right:74px;width:0;height:30px;border-left:1px solid #cbd5e1;animation:hwdrop 4.5s ease-in-out infinite alternate;pointer-events:none}',
    '.hw-spider svg{position:absolute;left:-10px;bottom:-17px;width:20px;height:20px}',
    '@keyframes hwdrop{0%{height:26px}100%{height:74px}}',
    /* graveyard + pumpkins along the bottom of the page header */
    '.hw-ground{position:absolute;left:0;bottom:-1px;width:100%;height:46px;background-repeat:repeat-x;background-position:left bottom;background-size:auto 46px;pointer-events:none;z-index:1}',
    /* greeting on the home page */
    '.hol-greet{display:inline-flex;align-items:center;gap:.45rem;background:rgba(249,115,22,.12);border:1px solid rgba(249,115,22,.4);color:#fdba74;border-radius:999px;padding:.25rem .8rem;font-size:.78rem;font-weight:700;margin-bottom:1rem;letter-spacing:.02em}',
    /* orange accents */
    'html.hol-hween .sec-title .ic{color:#fb923c}',
    'html.hol-hween .tab.on{background:rgba(249,115,22,.12);border-color:#fb923c;color:#fdba74}',
    'html.hol-hween .pill-new{background:linear-gradient(90deg,#f97316,#fb923c)!important;color:#fff!important}',
    /* flying bats + visitor toggle */
    '#hol-bats{position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:150}',
    '.hol-toggle{position:fixed;right:14px;bottom:14px;z-index:200;background:var(--card,#182030);border:1px solid var(--bdr2,#2d3f5e);color:var(--txt,#f1f5f9);border-radius:999px;padding:.45rem .85rem;font-size:.8rem;font-weight:700;cursor:pointer;box-shadow:0 6px 18px rgba(0,0,0,.4);font-family:inherit}',
    '.hol-toggle:hover{border-color:#fb923c}',
    '@media(max-width:640px){.hw-web{width:78px;height:78px}.hw-spider{right:40px}}',
    '@media(prefers-reduced-motion:reduce){.hol-lights li,.hw-spider{animation:none}}',
  ].join('\n');

  // quarter cobweb drawn from the top-left corner (mirrored for the right corner with CSS)
  function webSvg(cls) {
    var A = [0, 22.5, 45, 67.5, 90], R = [28, 54, 80, 106], d = '', rad = Math.PI / 180;
    A.forEach(function (a) { d += 'M0 0L' + (Math.cos(a * rad) * 108).toFixed(1) + ' ' + (Math.sin(a * rad) * 108).toFixed(1); });
    R.forEach(function (r) {
      for (var i = 0; i < A.length - 1; i++) {
        var a0 = A[i] * rad, a1 = A[i + 1] * rad, am = (a0 + a1) / 2;
        d += 'M' + (Math.cos(a0) * r).toFixed(1) + ' ' + (Math.sin(a0) * r).toFixed(1) +
          'Q' + (Math.cos(am) * r * 0.8).toFixed(1) + ' ' + (Math.sin(am) * r * 0.8).toFixed(1) + ' ' +
          (Math.cos(a1) * r).toFixed(1) + ' ' + (Math.sin(a1) * r).toFixed(1);
      }
    });
    return '<svg class="hw-web ' + cls + '" viewBox="0 0 110 110" aria-hidden="true"><path d="' + d + '" fill="none" stroke="#cbd5e1" stroke-width="1" stroke-linecap="round"/></svg>';
  }
  var SPIDER_SVG = '<svg viewBox="0 0 20 20" aria-hidden="true"><g stroke="#a78bfa" stroke-width="1.2" fill="none" stroke-linecap="round">' +
    '<path d="M6 9L1 5M6 11L1 12M7 13L3 18M7 7L4 2M14 9L19 5M14 11L19 12M13 13L17 18M13 7L16 2"/></g>' +
    '<circle cx="10" cy="12" r="5" fill="#1e1033" stroke="#a78bfa" stroke-width="1"/><circle cx="10" cy="6.5" r="3" fill="#1e1033" stroke="#a78bfa" stroke-width="1"/>' +
    '<circle cx="8.8" cy="6" r=".9" fill="#fb923c"/><circle cx="11.2" cy="6" r=".9" fill="#fb923c"/></svg>';

  // One repeating tile of ground with a pumpkin, a tombstone and a small pumpkin
  function groundTile() {
    function pumpkin(cx, s) {
      return '<g transform="translate(' + cx + ' 34) scale(' + s + ') translate(' + (-cx) + ' -34)">' +
        '<ellipse cx="' + cx + '" cy="23" rx="12" ry="9.5" fill="#f97316"/>' +
        '<path d="M' + (cx - 5) + ' 14.5Q' + (cx - 10) + ' 23 ' + (cx - 5) + ' 31.5M' + (cx + 5) + ' 14.5Q' + (cx + 10) + ' 23 ' + (cx + 5) + ' 31.5" stroke="#c2410c" stroke-width="1.4" fill="none"/>' +
        '<rect x="' + (cx - 1.6) + '" y="11" width="3.2" height="4.5" rx="1" fill="#4d7c0f"/>' +
        '<path d="M' + (cx - 6.5) + ' 20l3-2.4 1 3zM' + (cx + 6.5) + ' 20l-3-2.4-1 3z" fill="#3b0764"/>' +
        '<path d="M' + (cx - 6) + ' 25.5l2 2 2-2 2 2 2-2 2 2" stroke="#3b0764" stroke-width="1.5" fill="none" stroke-linejoin="round"/></g>';
    }
    function tomb(cx) {
      return '<path d="M' + (cx - 7) + ' 34V21Q' + (cx - 7) + ' 12 ' + cx + ' 12Q' + (cx + 7) + ' 12 ' + (cx + 7) + ' 21V34Z" fill="#2b1a4a" stroke="#4c3380" stroke-width="1"/>' +
        '<path d="M' + cx + ' 16V24M' + (cx - 3) + ' 19H' + (cx + 3) + '" stroke="#7c5cc4" stroke-width="1.3" stroke-linecap="round"/>';
    }
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="34" viewBox="0 0 360 34">' +
      '<path d="M0 34V30Q22 26 45 30T90 30T135 30T180 30T225 30T270 30T315 30T360 30V34Z" fill="#140a24" stroke="#3b2266" stroke-width="1"/>' +
      pumpkin(90, 1) + tomb(235) + pumpkin(318, 0.7) + '</svg>';
    return 'data:image/svg+xml,' + encodeURIComponent(svg);
  }

  function halloween() {
    var added = [];
    var root = document.documentElement;
    root.classList.add('hol-hween');
    root.setAttribute('data-hol-page', (location.pathname.replace(/^\/|\.html$/g, '') || 'index').split('/')[0]);

    var style = document.createElement('style');
    style.id = 'hol-style';
    style.textContent = HALLOWEEN_CSS;
    document.head.appendChild(style);
    added.push(style);

    // String lights, cobwebs and the spider, just under the nav bar
    var wrap = document.createElement('div');
    wrap.className = 'hol-lights-wrap';
    wrap.innerHTML = '<ul class="hol-lights" aria-hidden="true"></ul>' + webSvg('l') + webSvg('r') + '<div class="hw-spider" aria-hidden="true">' + SPIDER_SVG + '</div>';
    var nav = document.querySelector('nav.nav');
    if (nav && nav.parentNode) nav.parentNode.insertBefore(wrap, nav.nextSibling);
    else document.body.insertBefore(wrap, document.body.firstChild);
    added.push(wrap);
    var ul = wrap.firstChild;
    var COLORS = ['#f97316', '#a855f7', '#84cc16', '#fb923c', '#8b5cf6', '#f97316'];
    function buildLights() {
      var n = Math.ceil(window.innerWidth / 55) + 1, h = '';
      for (var i = 0; i < n; i++) h += '<li style="--c:' + COLORS[i % COLORS.length] + ';--d:' + ((i % 3) * 0.4 + (i % 2) * 0.2).toFixed(1) + 's"></li>';
      ul.innerHTML = h;
    }
    buildLights();

    // Graveyard along the bottom of the page header; greeting on the home page
    var header = document.querySelector('.hero') || document.querySelector('.phdr');
    var headerPB = null;
    if (header) {
      headerPB = header.style.paddingBottom;
      var pb = parseFloat(getComputedStyle(header).paddingBottom) || 0;
      header.style.paddingBottom = (pb + 32) + 'px';
      var ground = document.createElement('div');
      ground.className = 'hw-ground';
      ground.setAttribute('aria-hidden', 'true');
      ground.style.backgroundImage = 'url("' + groundTile() + '")';
      header.appendChild(ground);
      added.push(ground);
    }
    var heroWrap = document.querySelector('.hero .wrap');
    if (heroWrap) {
      var greet = document.createElement('div');
      greet.className = 'hol-greet';
      greet.textContent = '🎃 Happy Halloween from CapeSearch';
      heroWrap.insertBefore(greet, heroWrap.firstChild);
      added.push(greet);
    }

    // Flying bats + the visitor's on/off button
    var cv = document.createElement('canvas');
    cv.id = 'hol-bats';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hol-toggle';
    document.body.appendChild(cv);
    document.body.appendChild(btn);
    added.push(cv, btn);

    var ctx = cv.getContext('2d'), bats = [], W = 0, H = 0, raf = null;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    var on = false;
    function mk(anywhere) {
      var dir = Math.random() < 0.5 ? -1 : 1;
      return {
        x: anywhere ? Math.random() * W : (dir > 0 ? -50 : W + 50),
        y: H * 0.06 + Math.random() * H * 0.62,
        vx: (0.8 + Math.random() * 1.4) * dir,
        s: 0.7 + Math.random() * 0.7,
        wob: 14 + Math.random() * 30,
        ph: Math.random() * 6.28,
        fs: 0.014 + Math.random() * 0.008,
      };
    }
    function size() {
      W = window.innerWidth; H = window.innerHeight;
      cv.width = W * dpr; cv.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var want = Math.max(4, Math.min(11, Math.round(W / 130)));
      while (bats.length < want) bats.push(mk(true));
      bats.length = want;
    }
    function drawBat(x, y, s, flap) {
      var tip = -9 + flap * 13;                       // wing tip height: flap -1..1
      ctx.save();
      ctx.translate(x, y); ctx.scale(s, s);
      ctx.fillStyle = '#1e1033'; ctx.strokeStyle = '#a78bfa'; ctx.lineWidth = 1.1; ctx.lineJoin = 'round';
      for (var side = -1; side <= 1; side += 2) {      // left and right wing
        ctx.save(); ctx.scale(side, 1);
        ctx.beginPath();
        ctx.moveTo(2, -2);
        ctx.quadraticCurveTo(15, tip - 9, 31, tip);
        ctx.quadraticCurveTo(28, tip + 6, 23, tip + 5);
        ctx.quadraticCurveTo(21, tip + 11, 15, tip + 8);
        ctx.quadraticCurveTo(12, tip + 13, 7, tip + 9);
        ctx.quadraticCurveTo(5, 6, 2, 7);
        ctx.closePath(); ctx.fill(); ctx.stroke();
        ctx.restore();
      }
      ctx.beginPath(); ctx.ellipse(0, 2, 4, 7.5, 0, 0, 6.283); ctx.fill(); ctx.stroke();            // body
      ctx.beginPath(); ctx.arc(0, -6, 3.6, 0, 6.283); ctx.fill(); ctx.stroke();                     // head
      ctx.beginPath(); ctx.moveTo(-3.2, -7.5); ctx.lineTo(-2.6, -13); ctx.lineTo(-0.4, -9); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(3.2, -7.5); ctx.lineTo(2.6, -13); ctx.lineTo(0.4, -9); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#fb923c';
      ctx.beginPath(); ctx.arc(-1.4, -6.3, 0.8, 0, 6.283); ctx.arc(1.4, -6.3, 0.8, 0, 6.283); ctx.fill();   // glowing eyes
      ctx.restore();
    }
    function tick(t) {
      ctx.clearRect(0, 0, W, H);
      for (var i = 0; i < bats.length; i++) {
        var b = bats[i];
        b.x += b.vx;
        if ((b.vx > 0 && b.x > W + 60) || (b.vx < 0 && b.x < -60)) { bats[i] = mk(false); continue; }
        drawBat(b.x, b.y + Math.sin(b.x * 0.012 + b.ph) * b.wob, b.s, Math.sin(t * b.fs + b.ph));
      }
      raf = requestAnimationFrame(tick);
    }
    function setBats(v, remember) {
      on = v;
      if (remember) { try { localStorage.setItem('cs-bats', v ? 'on' : 'off'); } catch (e) {} }
      btn.textContent = '🦇 Bats: ' + (v ? 'on' : 'off');
      if (v && !raf) { size(); raf = requestAnimationFrame(tick); }
      if (!v && raf) { cancelAnimationFrame(raf); raf = null; ctx.clearRect(0, 0, W, H); }
    }
    var saved = null;
    try { saved = localStorage.getItem('cs-bats'); } catch (e) {}
    btn.addEventListener('click', function () { setBats(!on, true); });
    setBats(saved ? saved === 'on' : !reduce, false);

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
      root.classList.remove('hol-hween');
      root.removeAttribute('data-hol-page');
    };
  }

  var THEMES = { christmas: christmas, halloween: halloween };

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
