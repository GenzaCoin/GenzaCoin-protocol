(function () {
  const R = window.GENZA_REGISTER;
  const M = window.GenzaMarket;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const stated = (rec) => Boolean(rec && rec.state === 'stated');
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  /* ---------- formatting ---------- */
  const DASH = '—';
  const compact = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 2 });
  const format = {
    price: (v) => (v >= 1 ? '$' + v.toLocaleString('en-US', { maximumFractionDigits: 2 })
      : '$' + v.toLocaleString('en-US', { maximumSignificantDigits: 4 })),
    change: (v) => (v > 0 ? '▲ ' : v < 0 ? '▼ ' : '') + Math.abs(v).toFixed(2) + '%',
    volume: (v) => compact.format(v),
    liquidity: (v) => compact.format(v),
    count: (v) => String(Math.round(v)),
  };

  /* Count from the old value to the new one, then flash. */
  function setValue(node, value, kind) {
    const old = node._value;
    node._value = value;
    cancelAnimationFrame(node._frame);
    if (kind === 'change') node.classList.toggle('down', value !== null && value < 0);
    if (value === null) { node.textContent = DASH; return; }
    if (old === undefined || old === null || old === value || still.matches || document.hidden) {
      node.textContent = format[kind](value);
      return;
    }
    const start = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - start) / 700);
      node.textContent = format[kind](old + (value - old) * (1 - (1 - t) ** 3));
      if (t < 1) node._frame = requestAnimationFrame(step);
    };
    node._frame = requestAnimationFrame(step);
    node.classList.remove('flash');
    void node.offsetWidth;
    node.classList.add('flash');
  }

  /* ---------- logos: first candidate that loads, else brand image or letter ---------- */
  function setLogo(box, candidates, letter) {
    const key = candidates.join('|') + '#' + letter;
    if (box._key === key) return;
    box._key = key;
    const tryAt = (i) => {
      if (i >= candidates.length) { box.replaceChildren(document.createTextNode(letter)); return; }
      const img = new Image();
      img.alt = '';
      img.width = img.height = 40;
      img.referrerPolicy = 'no-referrer';
      if (candidates[i].startsWith('./')) img.className = 'brand-fallback';
      img.onerror = () => tryAt(i + 1);
      img.src = candidates[i];
      box.replaceChildren(img);
    };
    tryAt(0);
  }
  const letterOf = (row) => [...(row.symbol || row.name || '?')][0].toUpperCase();

  /* ---------- rows ---------- */
  const FIELDS = [['price', 'Price'], ['change', '24h'], ['volume', 'Volume'], ['liquidity', 'Liquidity']];
  function makeRow(own) {
    const li = el('li', 'row spot' + (own ? ' row-own' : ''));
    const inner = el('a', 'row-inner');
    const who = el('div', 'who');
    const rank = el('span', 'rank');
    const logo = el('span', 'logo');
    const names = el('span', 'names');
    const sym = el('span', 'sym');
    const name = el('span', 'name');
    names.append(sym, name);
    who.append(rank, logo, el('i', 'tick'), names);
    inner.append(who);
    const cells = {};
    for (const [key, label] of FIELDS) {
      const cell = el('div', 'cell');
      const value = el('b');
      cell.append(el('small', '', label), value);
      inner.append(cell);
      cells[key] = value;
    }
    li.append(inner);
    li.parts = { inner, rank, logo, sym, name, cells };
    return li;
  }
  function link(inner, url) {
    if (url) { inner.href = url; inner.target = '_blank'; inner.rel = 'noreferrer'; }
    else { inner.removeAttribute('href'); inner.removeAttribute('target'); }
  }
  function fill(li, row, rank) {
    const p = li.parts;
    p.rank.textContent = rank;
    p.sym.textContent = row.symbol || DASH;
    p.name.textContent = row.error ? 'Feed error' : row.stale ? (row.name || DASH) + ' · held' : row.name || DASH;
    setLogo(p.logo, row.logo ? [row.logo] : [], letterOf(row));
    link(p.inner, row.url);
    for (const [key] of FIELDS) setValue(p.cells[key], row[key], key);
  }

  /* ---------- own token (row 1) ---------- */
  const list = $('#rows');
  const ownRow = makeRow(true);
  const hasCa = stated(R.ca);
  const BRAND = './assets/genza-mark.png';
  const own = { dex: null, pump: null, failed: false };
  function drawOwn() {
    const p = ownRow.parts;
    p.rank.textContent = '1';
    if (!hasCa) {
      p.sym.textContent = R.project.value;
      p.name.textContent = '· · · · ·';
      setLogo(p.logo, [BRAND], 'G');
      for (const [key] of FIELDS) p.cells[key].textContent = '· · · · ·';
      link(p.inner, null);
      return;
    }
    const dex = own.dex;
    const pump = own.pump;
    p.sym.textContent = (dex && dex.symbol) || (pump && pump.symbol) || R.project.value;
    p.name.textContent = (dex && dex.name) || (pump && pump.name) || (own.failed ? 'Feed error' : '· · · · ·');
    setLogo(p.logo, [M.httpsUrl(pump && pump.image_uri), dex && dex.logo, BRAND].filter(Boolean), letterOf({ symbol: p.sym.textContent }));
    link(p.inner, dex && dex.url);
    for (const [key] of FIELDS) setValue(p.cells[key], dex ? dex[key] : null, key);
  }
  /* Two independent requests: whichever lands first paints first. */
  function loadOwn() {
    if (!hasCa) return;
    const ca = R.ca.value;
    if (stated(R.ownDexSource)) {
      M.getJson(R.ownDexSource.url + ca).then((data) => {
        const pair = M.pickPair(data.pairs, ca);
        if (!pair) throw new Error('no pair');
        own.dex = M.toRow(ca, pair);
        own.failed = false;
      }).catch(() => { own.failed = true; }).finally(drawOwn);
    }
    if (stated(R.ownPumpSource)) {
      M.getJson(R.ownPumpSource.url + ca, { tries: 1 }).then((data) => { own.pump = data; drawOwn(); }).catch(() => {});
    }
  }

  /* ---------- board ---------- */
  const rowNodes = new Map();
  let board = [];
  let painted = false;

  function skeletons() {
    drawOwn();
    list.replaceChildren(ownRow, ...Array.from({ length: 9 }, () => {
      const li = el('li', 'row skeleton');
      li.setAttribute('aria-hidden', 'true');
      const inner = el('div', 'row-inner');
      const who = el('div', 'who');
      const names = el('span', 'names');
      names.style.flex = '1';
      names.append(el('span', 'bone'));
      who.append(el('span', 'logo'), names);
      inner.append(who, ...FIELDS.map(() => { const c = el('div', 'cell'); c.append(el('span', 'bone')); return c; }));
      li.append(inner);
      return li;
    }));
  }

  function drawBoard() {
    const trending = board.filter((r) => !(hasCa && r.address === R.ca.value)).slice(0, 9);
    const nodes = trending.map((row, i) => {
      let li = rowNodes.get(row.address);
      if (!li) { li = makeRow(false); rowNodes.set(row.address, li); }
      fill(li, row, String(i + 2));
      if (!painted && !still.matches) { li.classList.add('row-in'); li.style.animationDelay = (i + 1) * 90 + 'ms'; }
      else { li.classList.remove('row-in'); li.style.animationDelay = ''; }
      return li;
    });
    drawOwn();
    list.replaceChildren(ownRow, ...nodes);
    painted = true;
    drawTicker();
    drawSummary();
    drawStats();
  }

  function drawFailure() {
    const blank = M.toRow('', null);
    const nodes = Array.from({ length: 9 }, (_, i) => {
      const li = makeRow(false);
      fill(li, { ...blank, error: true }, String(i + 2));
      return li;
    });
    drawOwn();
    list.replaceChildren(ownRow, ...nodes);
    $('#ticker').replaceChildren(el('span', 'ticker-item', DASH + '  Feed unreachable, retrying'));
    $('#ticker').style.animation = 'none';
  }

  function drawTicker() {
    const track = $('#ticker');
    const group = () => board.map((row) => {
      const item = el('span', 'ticker-item');
      const logo = el('span', 'logo');
      setLogo(logo, row.logo ? [row.logo] : [], letterOf(row));
      item.append(logo, el('b', '', row.symbol || DASH),
        el('span', '', row.price === null ? DASH : format.price(row.price)),
        el('span', '', row.change === null ? DASH : format.change(row.change)));
      return item;
    });
    /* second copy makes the loop seamless; hidden from assistive tech */
    const twin = still.matches ? [] : group();
    twin.forEach((n) => n.setAttribute('aria-hidden', 'true'));
    const key = board.map((r) => [r.address, r.price, r.change, r.logo].join()).join();
    if (track._key === key) return;
    track._key = key;
    track.style.animation = '';
    track.replaceChildren(...group(), ...twin);
  }

  function drawStats() {
    const rows = board.filter((r) => !r.error);
    const sum = (key) => (rows.some((r) => r[key] !== null) ? rows.reduce((t, r) => t + (r[key] || 0), 0) : null);
    setValue($('#stat-rows'), rows.length || null, 'count');
    setValue($('#stat-volume'), sum('volume'), 'volume');
    setValue($('#stat-liquidity'), sum('liquidity'), 'liquidity');
    setValue($('#stat-up'), rows.length ? rows.filter((r) => r.change > 0).length : null, 'count');
  }

  function drawSummary() {
    $('#sum-count').textContent = String(board.filter((r) => !r.error).length);
    const best = board.filter((r) => r.change !== null).sort((a, b) => b.change - a.change)[0];
    $('#sum-best').textContent = best ? (best.symbol || DASH) + ' ' + format.change(best.change) : DASH;
  }

  /* ---------- polling: follows the market-source record only ---------- */
  const PERIOD = 60000;
  let timer = 0;
  let busy = false;
  let failures = 0;
  function status(text, bad) {
    $('#status').textContent = text;
    $('.pill').classList.toggle('bad', Boolean(bad));
  }
  async function poll() {
    clearTimeout(timer);
    if (busy || document.hidden) return;
    busy = true;
    loadOwn();
    try {
      board = await M.loadBoard(R.marketSource, board);
      failures = 0;
      drawBoard();
      const partial = board.some((r) => r.stale || r.error);
      status(partial ? 'Live, with gaps' : 'Live', false);
      $('#board-note').textContent = 'Refreshes each minute while this tab stays open.';
    } catch (err) {
      failures++;
      if (board.length) {
        status('Holding last data', true);
        $('#board-note').textContent = 'Error reaching DexScreener. Showing the previous good figures and retrying.';
      } else {
        drawFailure();
        status('Feed offline', true);
        $('#board-note').textContent = 'Error reaching DexScreener. Another attempt follows shortly.';
      }
    } finally {
      busy = false;
      if (!document.hidden) timer = setTimeout(poll, M.nextDelay(failures, PERIOD));
    }
  }

  skeletons();
  if (stated(R.marketSource)) {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) clearTimeout(timer);
      else poll();
    });
    /* a tab opened in the background still loads once it is shown */
    poll();
  } else {
    status('Feed not configured', true);
  }

  /* ---------- contract address copy ---------- */
  if (hasCa) {
    $$('button.ca').forEach((button) => {
      let reset = 0;
      const hint = $('.ca-hint', button);
      button.addEventListener('click', async () => {
        let ok = true;
        try {
          await navigator.clipboard.writeText(R.ca.value);
        } catch (err) {
          const area = el('textarea');
          area.value = R.ca.value;
          document.body.append(area);
          area.select();
          ok = document.execCommand('copy');
          area.remove();
        }
        button.classList.toggle('copied', ok);
        hint.textContent = ok ? 'Copied ✓' : 'Select & copy';
        clearTimeout(reset);
        reset = setTimeout(() => { button.classList.remove('copied'); hint.textContent = 'Copy'; }, 1600);
      });
    });
  }

  /* ---------- header, menu, FAQ ---------- */
  const header = $('.header');
  const menu = $('#menu');
  const menuBtn = $('.menu-btn');
  const setMenu = (open) => {
    menu.hidden = !open;
    menuBtn.setAttribute('aria-expanded', String(open));
    menuBtn.setAttribute('aria-label', open ? 'Hide navigation' : 'Show navigation');
  };
  menuBtn.addEventListener('click', () => setMenu(menu.hidden));
  menu.addEventListener('click', (e) => { if (e.target.closest('a')) setMenu(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });
  const sizeHead = () => { if (menu.hidden) document.documentElement.style.setProperty('--head', header.offsetHeight + 12 + 'px'); };
  new ResizeObserver(sizeHead).observe(header);

  $$('.qa button').forEach((button) => button.addEventListener('click', () => {
    const item = button.closest('.qa');
    const open = !item.classList.contains('open');
    $$('.qa').forEach((q) => { q.classList.remove('open'); $('button', q).setAttribute('aria-expanded', 'false'); });
    item.classList.toggle('open', open);
    button.setAttribute('aria-expanded', String(open));
  }));

  /* ---------- scroll reveal with a damped spring ---------- */
  function spring(stiffness = 100, damping = 16, mass = 1) {
    const frames = [0];
    let x = 0;
    let v = 0;
    const dt = 1 / 240;
    for (let i = 1; i < 240 * 3; i++) {
      v += ((-stiffness * (x - 1) - damping * v) / mass) * dt;
      x += v * dt;
      if (i % 4 === 0) frames.push(x);
      if (i % 4 === 0 && Math.abs(1 - x) < 0.001 && Math.abs(v) < 0.01) break;
    }
    frames.push(1);
    return { frames, duration: ((frames.length - 1) * 1000) / 60 };
  }
  const curve = spring();
  const targets = $$('[data-reveal]');
  if (!still.matches && 'IntersectionObserver' in window && Element.prototype.animate) {
    const seen = new IntersectionObserver((entries) => entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      const node = entry.target;
      seen.unobserve(node);
      node.style.opacity = '';
      node.animate(curve.frames.map((x) => ({ opacity: Math.min(1, Math.max(0, x)), transform: `translateY(${16 * (1 - x)}px)` })),
        { duration: curve.duration, delay: +node.dataset.delay || 0, fill: 'backwards', easing: 'linear' });
    }), { rootMargin: '0px 0px -8% 0px' });
    targets.forEach((node) => { node.style.opacity = '0'; seen.observe(node); });
  }

  /* ---------- progress, parallax, spotlight ---------- */
  const layers = $$('[data-depth]');
  const hero = $('#hero');
  let px = 0;
  let py = 0;
  let queued = false;
  function frame() {
    queued = false;
    header.classList.toggle('scrolled', scrollY > 8);
    const max = document.documentElement.scrollHeight - innerHeight;
    $('#progress').style.transform = `scaleX(${max > 0 ? Math.min(1, scrollY / max) : 0})`;
    const calm = still.matches;
    const sy = Math.min(scrollY, hero.offsetHeight);
    for (const layer of layers) {
      const d = +layer.dataset.depth;
      layer.style.translate = calm ? '' : `${px * d}px ${py * d + sy * d * 0.006}px`;
    }
  }
  const queue = () => { if (!queued) { queued = true; requestAnimationFrame(frame); } };
  addEventListener('scroll', queue, { passive: true });
  addEventListener('resize', queue);
  still.addEventListener('change', () => { queue(); targets.forEach((n) => { n.style.opacity = ''; }); });
  hero.addEventListener('pointermove', (e) => {
    if (still.matches || e.pointerType !== 'mouse') return;
    px = e.clientX / innerWidth - 0.5;
    py = e.clientY / innerHeight - 0.5;
    queue();
  });
  document.addEventListener('pointermove', (e) => {
    const spot = e.target.closest && e.target.closest('.spot');
    if (!spot || still.matches) return;
    const box = spot.getBoundingClientRect();
    spot.style.setProperty('--mx', e.clientX - box.left + 'px');
    spot.style.setProperty('--my', e.clientY - box.top + 'px');
  }, { passive: true });
  frame();
})();
