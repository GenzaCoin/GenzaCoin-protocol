// Gates for both contract-address branches, plus a mutation harness that proves the gates can fail.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { openBrowser, WIDTHS } from './browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);
const TMP = '.gate-tmp';
const read = (p) => fs.readFileSync(p, 'utf8');
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const textFiles = (dir) => walk(dir).filter((f) => /\.(html|js|css|svg|json|md)$/.test(f));
const assert = (ok, msg) => { if (!ok) throw new Error(msg); };
const register = JSON.parse(read('src/register.json'));
const stated = (r) => r.state === 'stated';

/* A throwaway address made from random bytes, so no real token is ever hard-coded. */
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const fakeAddress = () => [...crypto.randomBytes(44)].map((b) => B58[b % 58]).join('');

/* ---------- page gates: each takes a built directory and the register it was built from ---------- */
const visibleText = (html) => html.replace(/<meta name="(viewport|theme-color)"[^>]*>/g, ' ').replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ')
  .replace(/<[^>]*?(?:content|aria-label|alt)="([^"]*)"[^>]*>/g, ' $1. ')
  .replace(/<\/(p|h1|h2|h3|li|div|a|button|span|dt|dd|title|b|em)>/g, '. ').replace(/<[^>]+>/g, ' ');
const jsStrings = (js) => [...js.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/'((?:[^'\\\n]|\\.)*)'/g)].map((m) => m[1]).join('. ');
const copyOf = (dir) => visibleText(read(`${dir}/index.html`)) + '. ' + jsStrings(read(`${dir}/js/app.js`));
const cssOf = (dir) => walk(dir).filter((f) => f.endsWith('.css')).map(read).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');

/* One browser for the whole run; measurements are cached per built directory until it changes. */
let browser;
const measured = new Map();
async function layouts(dir) {
  if (!measured.has(dir)) {
    const out = [];
    for (const width of WIDTHS) out.push(await browser.measure(dir, width));
    measured.set(dir, out);
  }
  return measured.get(dir);
}

const gates = {
  'logo copied into output': (dir) => {
    const src = fs.readFileSync('brand/LOGO GENZA PNG.png');
    assert(fs.existsSync(`${dir}/assets/genza-logo.png`) && src.equals(fs.readFileSync(`${dir}/assets/genza-logo.png`)), 'original logo missing or altered');
    for (const f of ['genza-mark.png', 'genza-mark-lg.png']) assert(fs.existsSync(`${dir}/assets/${f}`), f + ' missing');
  },
  'relative paths resolve': (dir) => {
    const html = read(`${dir}/index.html`);
    const refs = [...html.matchAll(/(?:src|href)="(\.\/[^"]+)"/g)].map((m) => m[1]);
    assert(refs.includes('./assets/genza-mark.png') && refs.includes('./assets/genza-logo.png'), 'logo not referenced');
    for (const r of refs) assert(fs.existsSync(path.join(dir, r)), 'broken path ' + r);
    assert(!/(?:src|href)="\/(?!\/)/.test(html), 'root-absolute path');
  },
  'contract slot matches record': (dir, reg) => {
    const html = read(`${dir}/index.html`);
    const slot = html.match(/<(button|div)[^>]*id="ca"[\s\S]*?<\/\1>/);
    assert(slot, 'no slot');
    assert(html.indexOf('id="ca"') < html.indexOf('<main'), 'slot is not at the top');
    if (stated(reg.ca)) assert(slot[1] === 'button' && slot[0].includes(`>${reg.ca.value}<`), 'stated address not shown in full');
    else assert(slot[1] === 'div' && slot[0].includes('aria-disabled="true"'), 'unstated slot must be inert');
  },
  'link rule for socials': (dir, reg) => {
    const html = read(`${dir}/index.html`);
    for (const key of ['x', 'github']) {
      const tags = [...html.matchAll(new RegExp(`<(a|span)\\b[^>]*data-social="${key}"[^>]*>`, 'g'))];
      assert(tags.length === 1, key + ' icon missing');
      if (stated(reg[key])) assert(tags[0][1] === 'a' && tags[0][0].includes(`href="${reg[key].url}"`), key + ' href wrong');
      else assert(tags[0][1] === 'span' && !/href=/.test(tags[0][0]), key + ' must have no href');
    }
  },
  'favicon is 32px vector': (dir) => {
    const svg = read(`${dir}/favicon.svg`);
    assert(/width="32" height="32" viewBox="0 0 32 32"/.test(svg) && /<path d="M[\d.]/.test(svg) && !/<image/.test(svg), 'bad favicon');
  },
  'hex only in tokens': (dir) => {
    for (const f of textFiles(dir)) {
      if (/tokens\.css$|favicon\.svg$/.test(f)) continue;
      const text = read(f).replace(/<meta name="theme-color"[^>]*>/, '').replace(/%23/g, '').replace(/href="#[\w-]+"/g, '');
      const hit = text.match(/#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b(?![\w-])/g);
      const colours = (hit || []).filter((h) => /\d/.test(h) || /^#(fff|FFF)/.test(h));
      assert(!colours.length, `${f}: ${colours.join(' ')}`);
      assert(!/rgba?\(|hsla?\(/.test(text), f + ': literal colour function');
    }
  },
  'addresses match the register': (dir, reg) => {
    const known = new Set(Object.values(reg).filter(stated).map((r) => r.value).filter(Boolean));
    for (const f of textFiles(dir)) {
      for (const m of read(f).match(/0x[0-9a-fA-F]{40}\b|\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g) || []) {
        const looksLikeKey = m.startsWith('0x') || (/\d/.test(m) && /[A-Z]/.test(m) && /[a-z]/.test(m));
        if (looksLikeKey) assert(known.has(m), `${f}: unregistered address ${m}`);
      }
    }
  },
  'unstated values never ship': (dir, reg) => {
    const shipped = JSON.parse(read(`${dir}/js/register.js`).replace(/^window\.GENZA_REGISTER = |;\s*$/g, ''));
    for (const [k, r] of Object.entries(reg)) {
      if (!stated(r)) assert(Object.keys(shipped[k]).join() === 'state', k + ' leaks a value');
    }
  },
  'no dates or clocks': (dir) => {
    const text = copyOf(dir);
    const hit = text.match(/\b(19|20)\d{2}\b|\b(jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d|\bas of\b|\bchecked\b|\bupdated at\b|\b\d{1,2}:\d{2}\b/i);
    assert(!hit, 'date-like text: ' + (hit && hit[0]));
    for (const f of walk(dir).filter((p) => p.endsWith('.js'))) assert(!/new Date|Date\.now|toLocale(Date|Time)String/.test(read(f)), f + ' formats time');
  },
  'no shared word pairs with reference': (dir) => {
    const banned = new Set(JSON.parse(read('test/reference-bigrams.json')));
    const shared = new Set();
    for (const part of copyOf(dir).split(/[.!?:]\s/)) {
      const w = part.toLowerCase().replace(/’/g, "'").match(/[a-z0-9$']+/g) || [];
      for (let i = 0; i < w.length - 1; i++) {
        const pair = w[i] + ' ' + w[i + 1];
        if (banned.has(crypto.createHash('sha1').update(pair).digest('hex').slice(0, 12))) shared.add(pair);
      }
    }
    assert(!shared.size, 'shared: ' + [...shared].join(' | '));
  },
  'motion rules present': (dir) => {
    const css = read(`${dir}/css/styles.css`);
    assert(/prefers-reduced-motion: reduce\)[\s\S]*animation: none !important; transition: none !important/.test(css), 'no reduced-motion kill switch');
    assert(/@keyframes ownPulse/.test(css) && /border-left: 2px solid var\(--color-accent\)/.test(css), 'own row styling missing');
    assert(!/\d(\.\d+)?ch\b/.test(css), 'ch unit used');
  },
  'every keyframe is applied to an element': (dir) => {
    const css = cssOf(dir);
    const markup = read(`${dir}/index.html`);
    const scripts = read(`${dir}/js/app.js`) + read(`${dir}/js/motion.js`) + markup;
    const exists = (token) => new RegExp(`(^|[\\s"'.#])${token}($|[\\s"'])`).test(scripts);
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
    const names = [...css.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]);
    assert(names.length, 'no keyframes found');
    for (const name of names) {
      const uses = rules.filter(([, , body]) => new RegExp(`animation(-name)?:[^;]*(^|[\\s,:])${name}($|[\\s,;!])`).test(body));
      const live = uses.some(([, selector]) => selector.split(',').some((one) =>
        [...one.replace(/:not\([^)]*\)/g, '').matchAll(/[.#]([a-zA-Z][\w-]*)/g)].every((m) => exists(m[1]))));
      assert(live, 'keyframes not applied: ' + name);
    }
  },
  'reduced motion covers effects and canvas': (dir) => {
    const css = cssOf(dir);
    const block = css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce)', css.indexOf('#field, .cursor-glow')));
    assert(/#field, \.cursor-glow[^{]*\{ display: none; \}/.test(block), 'canvas or cursor glow not switched off');
    assert(/if \(still\.matches\) return;/.test(read(`${dir}/js/motion.js`)), 'motion script has no early exit');
    assert(!/(animation(-name)?|transition):(?!\s*none)[^;}]*!important/.test(css), 'an !important rule would beat the kill switch');
  },
  'no external image or font outside the output': (dir) => {
    const html = read(`${dir}/index.html`);
    const allowed = /^https:\/\/fonts\.(googleapis|gstatic)\.com/; // web fonts already in use before this gate
    const loads = [
      ...[...html.matchAll(/<(?:img|source|script|video|audio|iframe)\b[^>]*?\ssrc(?:set)?="([^"]+)"/g)].map((m) => m[1]),
      ...[...html.matchAll(/<link\b[^>]*?\shref="([^"]+)"/g)].map((m) => m[1]),
      ...[...cssOf(dir).matchAll(/url\(\s*["']?((?:https?:)?\/\/[^"')]+)/g)].map((m) => m[1]),
      ...[...cssOf(dir).matchAll(/@import\s+["']([^"']+)/g)].map((m) => m[1]),
    ];
    const outside = loads.filter((u) => /^(https?:)?\/\//.test(u) && !allowed.test(u));
    assert(!outside.length, 'external: ' + outside.join(' '));
  },
  'market button and community cards follow the record': (dir, reg) => {
    const html = read(`${dir}/index.html`);
    const trade = [...html.matchAll(/<(a|span|button)\b[^>]*\sdata-trade\b[^>]*>/g)];
    assert(trade.length === 1, 'market button missing');
    if (stated(reg.ca)) assert(trade[0][1] === 'a' && trade[0][0].includes(reg.ca.value), 'market link wrong');
    else assert(trade[0][1] !== 'a' && !/href=|onclick=/.test(trade[0][0]) && trade[0][0].includes('aria-disabled="true"'), 'market button must be inert');
    for (const key of ['x', 'github']) {
      const card = [...html.matchAll(new RegExp(`<(a|div)\\b[^>]*data-community="${key}"[^>]*>`, 'g'))];
      assert(card.length === 1, key + ' card missing');
      if (stated(reg[key])) assert(card[0][1] === 'a' && card[0][0].includes(`href="${reg[key].url}"`), key + ' card href wrong');
      else assert(card[0][1] === 'div' && !/href=/.test(card[0][0]) && html.includes('Not announced yet.'), key + ' card must be inert');
    }
  },
  'no trust claims': (dir) => {
    const hit = copyOf(dir).match(/\b(audited|safe(r|ty)?|secured?|guarantee[ds]?|verified|partnered|endorsed)\b/i);
    assert(!hit, 'claim: ' + (hit && hit[0]));
  },
  'page weight within budget': (dir) => {
    const w = weight(dir);
    assert(w.css + w.js <= 60, `css+js ${(w.css + w.js).toFixed(1)} KB gzip is over 60`);
    assert(w.total <= 600, `total ${w.total.toFixed(1)} KB gzip is over 600`); // about 450 of it is the untouched original logo
  },
  'no horizontal overflow': async (dir) => {
    for (const m of await layouts(dir)) assert(!m.overflow.length, `${m.width}px: ${m.overflow.join(' ')}`);
  },
  'tap targets and contract bar at every width': async (dir) => {
    for (const m of await layouts(dir)) {
      assert(!m.errors.length, `${m.width}px script error: ${m.errors[0]}`);
      assert(!m.small.length, `${m.width}px small: ${m.small.join(', ')}`);
      assert(m.ca, `${m.width}px: contract bar not fully visible (left,top,right,bottom,height,innerW,innerH,clientW,scrollY = ${m.caBox})`);
      assert(!m.hidden.length, `${m.width}px left invisible: ${m.hidden.join(', ')}`);
    }
  },
  'headings keep their words apart': async (dir) => {
    for (const m of await layouts(dir)) assert(!m.stacked.length, `${m.width}px: ${m.stacked.join(' | ')}`);
  },
  'reduced motion is still in the browser': async (dir) => {
    for (const width of [390, 1366]) {
      const m = await browser.measure(dir, width, { reduced: true });
      assert(m.running === 0, `${width}px: ${m.running} animations running`);
      assert(m.canvas === 'none', width + 'px: canvas shown');
      assert(!m.hidden.length, `${width}px left invisible: ${m.hidden.join(', ')}`);
    }
  },
};

function weight(dir) {
  const sum = (filter) => walk(dir).filter(filter).reduce((t, f) => t + zlib.gzipSync(fs.readFileSync(f), { level: 9 }).length, 0) / 1024;
  const assets = sum((f) => /\.(png|svg|jpe?g|webp|woff2?)$/.test(f));
  const js = sum((f) => f.endsWith('.js'));
  const css = sum((f) => f.endsWith('.css'));
  const html = sum((f) => f.endsWith('.html'));
  return { js, css, html, assets, total: js + css + html + assets };
}

/* ---------- source gates ---------- */
const sourceGates = {
  'palette sampled from assets': async () => {
    const colours = [...read('src/tokens.css').matchAll(/--[\w-]+:\s*#([0-9A-Fa-f]{6})/g)].map((m) => m[1].match(/../g).map((h) => parseInt(h, 16)));
    const best = colours.map(() => Infinity);
    for (const dir of ['brand', 'reference']) for (const f of fs.readdirSync(dir)) {
      const d = await sharp(path.join(dir, f)).removeAlpha().raw().toBuffer();
      for (let i = 0; i < d.length; i += 3) {
        for (let c = 0; c < colours.length; c++) {
          const gap = Math.abs(d[i] - colours[c][0]) + Math.abs(d[i + 1] - colours[c][1]) + Math.abs(d[i + 2] - colours[c][2]);
          if (gap < best[c]) best[c] = gap;
        }
      }
    }
    assert(colours.length >= 8 && best.every((g) => g <= 6), 'a token is not in any asset: ' + best.join(','));
  },
  'market ignores contract state': () => {
    assert(!/\bca\b|\.ca\b|GENZA_REGISTER/.test(read('src/js/market.js')), 'market.js reads the CA');
    const app = read('src/js/app.js');
    assert(/if \(stated\(R\.marketSource\)\)/.test(app), 'polling not tied to market source');
    assert(/PERIOD = 60000/.test(app) && /visibilitychange/.test(app), 'poll cadence or visibility pause missing');
    assert(app.includes('R.ownPumpSource') && app.includes('R.ownDexSource'), 'own-token sources missing');
  },
  'market logic': async () => {
    await import('../src/js/market.js');
    const M = globalThis.GenzaMarket;
    const list = [{ chainId: 'base', tokenAddress: 'z', totalAmount: 999 }, ...Array.from({ length: 14 }, (_, i) => ({ chainId: 'solana', tokenAddress: 't' + i, totalAmount: i }))];
    const top = M.topSolana(list);
    assert(top.length === 10 && top[0] === 't13' && !top.includes('z'), 'ranking');
    const pair = M.pickPair([{ baseToken: { address: 'a' }, volume: { h24: 1 }, id: 1 }, { baseToken: { address: 'a' }, volume: { h24: 9 }, id: 2 }], 'a');
    assert(pair.id === 2, 'pair by volume');
    const waits = [];
    let calls = 0;
    await M.getJson('u', { fetcher: async () => { if (++calls < 3) throw new Error('x'); return { ok: true, json: async () => 1 }; }, sleep: async (ms) => waits.push(ms) });
    assert(waits.join() === '1000,2000', 'backoff');
    assert([0, 1, 2, 3, 9].map((n) => M.nextDelay(n)).join() === '60000,5000,10000,20000,60000', 'cycle backoff');
    const fetcher = async (url) => {
      if (url === 'b') return { ok: true, json: async () => [{ chainId: 'solana', tokenAddress: 'q', totalAmount: 1 }] };
      throw new Error('down');
    };
    const kept = await M.loadBoard({ boostsUrl: 'b', tokenUrl: 't/' }, [{ address: 'q', price: 5 }], { fetcher, sleep: async () => {} });
    assert(kept[0].price === 5 && kept[0].stale, 'last good data lost');
    const fresh = await M.loadBoard({ boostsUrl: 'b', tokenUrl: 't/' }, [], { fetcher, sleep: async () => {} });
    assert(fresh[0].error && fresh[0].price === null, 'failure must show as error');
  },
  'repo hygiene': () => {
    assert(!fs.existsSync('CLAUDE.md') && !fs.existsSync('.claude'), 'agent files present');
    const files = ['README.md', 'LICENSE', 'docs/whitepaper.md', ...textFiles('src'), ...textFiles('scripts')].filter((f) => !f.endsWith('test.mjs'));
    for (const f of files) assert(!/claude|anthropic|co-authored|ai[- ]generated/i.test(read(f)), 'attribution in ' + f);
  },
  'repo documents': () => {
    assert(/MIT License/.test(read('LICENSE')) && /Copyright \(c\) 2026 GENZA/.test(read('LICENSE')), 'licence');
    for (const h of ['## Overview', '## Features', '## Links']) assert(read('README.md').includes(h), 'README ' + h);
    for (const h of [/vision/i, /tokenomics/i, /roadmap/i, /team/i]) assert(h.test(read('docs/whitepaper.md')), 'whitepaper ' + h);
  },
};

/* ---------- run ---------- */
let passed = 0;
let failed = 0;
const run = async (label, fn) => {
  try { await fn(); passed++; console.log('  pass  ' + label); }
  catch (err) { failed++; console.log(`  FAIL  ${label} — ${err.message}`); }
};
const build = (reg, name) => {
  const regFile = `${TMP}/${name}.json`;
  fs.writeFileSync(regFile, JSON.stringify(reg));
  execFileSync(process.execPath, ['scripts/build.mjs'], { env: { ...process.env, GENZA_REGISTER: regFile, GENZA_OUT: `${TMP}/${name}` }, stdio: 'pipe' });
  return `${TMP}/${name}`;
};

fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP);
try {
  browser = await openBrowser();
  const branches = {
    absent: { ...register, ca: { state: 'absent', value: null } },
    stated: { ...register, ca: { state: 'stated', value: fakeAddress() } },
  };
  const built = {};
  for (const [name, reg] of Object.entries(branches)) {
    console.log(`\nbranch: ca ${name}`);
    await run('build exits 0', () => { built[name] = build(reg, name); });
    for (const [label, gate] of Object.entries(gates)) await run(label, () => gate(built[name], reg));
  }
  const w = weight(built.absent);
  console.log(`\npage weight, gzip KB: js ${w.js.toFixed(1)}, css ${w.css.toFixed(1)}, html ${w.html.toFixed(1)}, assets ${w.assets.toFixed(1)}, total ${w.total.toFixed(1)}`);

  console.log('\nsource');
  for (const [label, gate] of Object.entries(sourceGates)) await run(label, gate);

  /* Mutations append to files or anchor on attributes present in every state. */
  console.log('\nmutations (each must be caught)');
  const append = (file, text) => (dir) => fs.appendFileSync(`${dir}/${file}`, text);
  const edit = (file, fn) => (dir) => fs.writeFileSync(`${dir}/${file}`, fn(read(`${dir}/${file}`)));
  const mutations = [
    ['logo copied into output', (dir) => fs.rmSync(`${dir}/assets/genza-logo.png`)],
    ['relative paths resolve', (dir) => fs.rmSync(`${dir}/js/app.js`)],
    ['contract slot matches record', edit('index.html', (h) => h.replace('id="ca"', 'id="ca-gone"'))],
    ['link rule for socials', edit('index.html', (h) => h.replace('data-social="x"', 'data-social="x" href="https://example.invalid/"'))],
    ['favicon is 32px vector', edit('favicon.svg', (s) => s.replace('viewBox', 'data-box'))],
    ['hex only in tokens', append('css/styles.css', '\n.m{color:#123456}\n')],
    ['addresses match the register', append('js/app.js', `\nconst m = '${fakeAddress().replace(/^.{3}/, '7Ab')}';\n`)],
    ['unstated values never ship', edit('js/register.js', (s) => {
      const data = JSON.parse(s.replace(/^window\.GENZA_REGISTER = |;\s*$/g, ''));
      const key = Object.keys(data).find((k) => data[k].state !== 'stated');
      data[key].value = 'leak';
      return `window.GENZA_REGISTER = ${JSON.stringify(data)};`;
    })],
    ['no dates or clocks', append('index.html', '<p>as of today</p>')],
    ['no shared word pairs with reference', append('index.html', '<p>Get early access</p>')],
    ['motion rules present', edit('css/styles.css', (c) => c.replace(/prefers-reduced-motion/g, 'prefers-nothing'))],
    ['every keyframe is applied to an element', append('css/motion.css', '\n@keyframes ghost { to { opacity: 0; } }\n')],
    ['reduced motion covers effects and canvas', edit('css/motion.css', (c) => c.replace('#field, .cursor-glow', '.cursor-glow'))],
    ['no external image or font outside the output', append('index.html', '<img src="https://example.invalid/a.png" alt="">')],
    ['market button and community cards follow the record', edit('index.html', (h) => h.replace('data-community="x"', 'data-community="x" href="https://example.invalid/"').replace('data-trade', 'data-trade href="#"'))],
    ['no trust claims', append('index.html', '<p>Fully audited</p>')],
    ['page weight within budget', (dir) => fs.writeFileSync(`${dir}/js/extra.js`, crypto.randomBytes(200000).toString('base64'))],
    ['no horizontal overflow', edit('index.html', (h) => h.replace('</main>', '<div style="width:2000px;height:4px"></div></main>'))],
    ['tap targets and contract bar at every width', append('css/styles.css', '\n.menu-btn { width: 20px; height: 20px; }\n')],
    ['headings keep their words apart', append('css/motion.css', '\nh2 .word { margin-left: -80px; }\n')],
    ['reduced motion is still in the browser', append('css/motion.css', '\nbody .run { animation: marquee 3s linear infinite !important; }\n')],
  ];
  for (const [name, reg] of Object.entries(branches)) {
    for (const [gate, mutate] of mutations) {
      const dir = `${TMP}/mutant`;
      fs.rmSync(dir, { recursive: true, force: true });
      fs.cpSync(built[name], dir, { recursive: true });
      mutate(dir);
      measured.delete(dir);
      await run(`[${name}] ${gate}`, async () => {
        let caught = false;
        try { await gates[gate](dir, reg); } catch { caught = true; }
        assert(caught, 'mutation survived');
      });
    }
  }
} finally {
  if (browser) await browser.close();
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} gates`);
process.exit(failed ? 1 : 0);
