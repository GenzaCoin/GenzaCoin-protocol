// Builds dist/. GENZA_REGISTER and GENZA_OUT let the tests build the other gate branch elsewhere inside the project.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.resolve(ROOT, process.env.GENZA_OUT || 'dist');
if (!OUT.startsWith(ROOT + path.sep)) throw new Error('output must stay inside the project');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const write = (p, data) => {
  fs.mkdirSync(path.dirname(path.join(OUT, p)), { recursive: true });
  fs.writeFileSync(path.join(OUT, p), data);
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const register = JSON.parse(read(process.env.GENZA_REGISTER || 'src/register.json'));
const STATES = ['stated', 'absent', 'unconfirmed'];
for (const [key, rec] of Object.entries(register)) {
  if (!STATES.includes(rec.state)) throw new Error(`register.${key}: unknown state`);
}
const stated = (rec) => rec.state === 'stated';
if (stated(register.ca) && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(register.ca.value || '')) {
  throw new Error('register.ca is stated but is not a Solana address');
}
for (const key of ['x', 'github', 'domain']) {
  if (stated(register[key]) && !/^https:\/\//.test(register[key].url || '')) throw new Error(`register.${key}: stated without https url`);
}

// Only stated values ever reach the browser.
const shipped = Object.fromEntries(Object.entries(register).map(([k, r]) => [k, stated(r) ? r : { state: r.state }]));

const LOGO = 'brand/LOGO GENZA PNG...png'; // RGBA glyph on transparency

/* Trace the glyph outline on the real pixel grid (alpha > 127). */
async function traceMark() {
  const { data, info } = await sharp(path.join(ROOT, LOGO)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const on = (x, y) => x >= 0 && y >= 0 && x < w && y < h && data[(y * w + x) * 4 + 3] > 127;
  const next = new Map();
  const edge = (a, b, c, d) => {
    const k = a + ',' + b;
    if (!next.has(k)) next.set(k, []);
    next.get(k).push([c, d]);
  };
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!on(x, y)) continue;
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1);
    if (!on(x, y - 1)) edge(x, y, x + 1, y);
    if (!on(x + 1, y)) edge(x + 1, y, x + 1, y + 1);
    if (!on(x, y + 1)) edge(x + 1, y + 1, x, y + 1);
    if (!on(x - 1, y)) edge(x, y + 1, x, y);
  }
  const loops = [];
  while (next.size) {
    const start = next.keys().next().value;
    let key = start;
    const loop = [];
    do {
      const list = next.get(key);
      const to = list.pop();
      if (!list.length) next.delete(key);
      loop.push(to);
      key = to.join();
    } while (key !== start && next.has(key));
    loops.push(loop);
  }
  const simplify = (pts, eps) => {
    if (pts.length < 3) return pts;
    const [ax, ay] = pts[0];
    const [bx, by] = pts[pts.length - 1];
    let max = 0, at = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      const len = Math.hypot(bx - ax, by - ay);
      const d = len ? Math.abs((by - ay) * pts[i][0] - (bx - ax) * pts[i][1] + bx * ay - by * ax) / len
        : Math.hypot(pts[i][0] - ax, pts[i][1] - ay);
      if (d > max) { max = d; at = i; }
    }
    return max > eps ? [...simplify(pts.slice(0, at + 1), eps).slice(0, -1), ...simplify(pts.slice(at), eps)] : [pts[0], pts[pts.length - 1]];
  };
  const size = 24;
  const scale = size / Math.max(x1 - x0, y1 - y0);
  const ox = (32 - (x1 - x0) * scale) / 2, oy = (32 - (y1 - y0) * scale) / 2;
  const d = loops.filter((l) => l.length > 200).map((loop) => {
    const half = loop.length >> 1; // split so the closed loop has two real chords
    const pts = [...simplify(loop.slice(0, half + 1), 3).slice(0, -1), ...simplify([...loop.slice(half), loop[0]], 3).slice(0, -1)];
    return 'M' + pts.map(([x, y]) => `${+((x - x0) * scale + ox).toFixed(2)} ${+((y - y0) * scale + oy).toFixed(2)}`).join('L') + 'Z';
  }).join('');
  return { d, view: [ox, oy, (x1 - x0) * scale, (y1 - y0) * scale].map((n) => +n.toFixed(2)).join(' '), box: { left: x0, top: y0, width: x1 - x0, height: y1 - y0 } };
}

const tokens = read('src/tokens.css');
const token = (name) => tokens.match(new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6})`))[1];

fs.rmSync(OUT, { recursive: true, force: true });
const { d: markPath, view: markBox, box } = await traceMark();

// Logo files: the original copied as-is, plus trimmed sizes. sharp premultiplies alpha while resizing,
// which matters here because the transparent pixels are pure black.
fs.mkdirSync(path.join(OUT, 'assets'), { recursive: true });
fs.copyFileSync(path.join(ROOT, 'brand/LOGO GENZA PNG.png'), path.join(OUT, 'assets/genza-logo.png'));
for (const [name, px] of [['genza-mark.png', 128], ['genza-mark-lg.png', 640]]) {
  await sharp(path.join(ROOT, LOGO)).extract(box).resize({ width: px }).png({ compressionLevel: 9 }).toFile(path.join(OUT, 'assets', name));
}

write('favicon.svg', `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${token('brand')}"/><path d="${markPath}" fill="${token('mark')}"/></svg>\n`);
write('css/tokens.css', tokens);
write('css/styles.css', read('src/styles.css'));
write('css/motion.css', read('src/motion.css'));
write('js/motion.js', read('src/js/motion.js'));
write('js/register.js', `window.GENZA_REGISTER = ${JSON.stringify(shipped, null, 2)};\n`);
write('js/market.js', read('src/js/market.js'));
write('js/app.js', read('src/js/app.js'));

// X mark and GitHub Octicon (mark-github, read from @primer/octicons).
const ICONS = {
  x: ['X', '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>'],
  github: ['GitHub', read('node_modules/@primer/octicons/build/svg/mark-github-24.svg').trim().replace(/^<svg[^>]*>/, '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">')],
};
const handle = (url) => { const u = new URL(url); return u.pathname.replace(/^\/|\/$/g, '') || u.hostname; };
const socials = Object.entries(ICONS).map(([key, [label, svg]]) => {
  const rec = register[key];
  return stated(rec)
    ? `<a class="social" data-social="${key}" href="${esc(rec.url)}" target="_blank" rel="noreferrer" aria-label="${label}: ${esc(handle(rec.url))}">${svg}</a>`
    : `<span class="social" data-social="${key}" role="img" aria-label="${label} link not published" aria-disabled="true">${svg}</span>`;
}).join('');

const caText = stated(register.ca) ? esc(register.ca.value) : 'Pending release';
const edge = '<span class="edge sweep" aria-hidden="true"><i></i></span>';
const caBar = (id) => (stated(register.ca)
  ? `<button type="button" class="ca" id="${id}" data-state="stated" aria-label="Copy contract address ${caText}">${edge}<span class="eyebrow">CA</span><span class="ca-value">${caText}</span><span class="ca-hint" aria-live="polite">Copy</span></button>`
  : `<div class="ca" id="${id}" data-state="${register.ca.state}" aria-disabled="true">${edge}<span class="eyebrow">CA</span><span class="ca-value">${caText}</span></div>`);

// Market button: a link only once the address is stated.
const trade = stated(register.ca)
  ? `<a class="btn btn-solid" data-trade href="https://dexscreener.com/solana/${caText}" target="_blank" rel="noreferrer">Open market page <span aria-hidden="true">↗</span></a>`
  : '<span class="btn btn-off" data-trade role="button" aria-disabled="true">Market page not open yet</span>';

const community = Object.entries(ICONS).map(([key, [label, svg]]) => {
  const rec = register[key];
  const body = (line) => `<span class="community-icon">${svg}</span><span class="community-text"><b>${label}</b><span>${line}</span></span>`;
  return stated(rec)
    ? `<a class="community-card tile spot" data-community="${key}" href="${esc(rec.url)}" target="_blank" rel="noreferrer">${body(esc(handle(rec.url)))}</a>`
    : `<div class="community-card tile" data-community="${key}" aria-disabled="true">${body('Not announced yet.')}</div>`;
}).join('');

const vars = {
  themeColor: token('abyss'),
  socials,
  caSlot: caBar('ca'),
  caBand: caBar('ca-band'),
  trade,
  community,
  markBox,
  caFooter: caText,
  markPath,
  chain: esc(register.chain.value),
  cluster: esc(register.chain.cluster),
  domainHandle: esc(handle(register.domain.url)),
};
write('index.html', read('src/index.template.html').replace(/\{\{(\w+)\}\}/g, (m, k) => {
  if (!(k in vars)) throw new Error('unknown placeholder ' + k);
  return vars[k];
}));

for (const f of ['assets/genza-logo.png', 'assets/genza-mark.png', 'assets/genza-mark-lg.png']) {
  if (!fs.existsSync(path.join(OUT, f))) throw new Error('logo missing from output: ' + f);
}
console.log(`built ${path.relative(ROOT, OUT)} (ca: ${register.ca.state})`);
