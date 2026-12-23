// Headless Chromium-family browser over the DevTools protocol, used by the layout gates and measurements.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const WIDTHS = [360, 390, 430, 1366, 1440];
const sleep = (t) => new Promise((r) => setTimeout(r, t));

const BROWSERS = [
  process.env.GENZA_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium',
  '/usr/bin/google-chrome',
].filter(Boolean);

/* Fixed market data with deliberately awkward values, so layout checks do not depend on the network. */
const STUB = `(() => {
  const pair = (address, i) => ({ baseToken: { address, symbol: i === 1 ? 'LONGSYMBOLNAMEHERE' : 'TOK' + i, name: 'An unusually long token name number ' + i },
    priceUsd: i % 2 ? '0.000001523' : '12345.67', priceChange: { h24: i % 3 ? 4821.55 : -99.73 }, volume: { h24: 987654321 }, liquidity: { usd: 123456789 }, url: 'https://dexscreener.com/solana' });
  window.fetch = async (url) => {
    const last = String(url).split('/').pop();
    let body;
    if (String(url).includes('token-boosts')) body = Array.from({ length: 10 }, (_, i) => ({ chainId: 'solana', tokenAddress: 'stub' + i, totalAmount: 100 - i }));
    else if (String(url).includes('/tokens/v1/')) body = [pair(last, +last.slice(4))];
    else if (String(url).includes('/latest/dex/tokens/')) body = { pairs: [pair(last, 0)] };
    else throw new Error('offline');
    return { ok: true, json: async () => body };
  };
})();`;

/* Runs inside the page. */
const PROBE = `(async () => {
  const pause = (t) => new Promise((r) => setTimeout(r, t));
  const finish = () => document.getAnimations().forEach((a) => { if (a.effect.getComputedTiming().iterations !== Infinity) a.finish(); });
  document.documentElement.style.scrollBehavior = 'auto';
  const hidden = [];
  for (const n of document.querySelectorAll('[data-reveal], h2')) {
    n.scrollIntoView({ block: 'center' });
    await pause(60);
  }
  /* anything a fast scroll passed over gets its own visit, with up to 4s for the observer to answer */
  await pause(300);
  for (const n of document.querySelectorAll('[data-reveal], h2')) {
    for (let t = 0; t < 40; t++) {
      finish();
      if (getComputedStyle(n).opacity === '1' && (!n.classList.contains('is-split') || n.tagName !== 'H2' || n.classList.contains('in') || matchMedia('(prefers-reduced-motion: reduce)').matches)) break;
      n.scrollIntoView({ block: 'center' });
      await pause(100);
    }
  }
  await pause(1200);
  finish();
  await pause(100);
  for (const n of document.querySelectorAll('[data-reveal], h2, h2 .word')) if (getComputedStyle(n).opacity !== '1') hidden.push(n.className || n.tagName);
  scrollTo(0, 0);
  await pause(150);
  /* words of one title must never sit on top of each other */
  const stacked = [];
  for (const title of document.querySelectorAll('h1, h2')) {
    const boxes = [...title.querySelectorAll('.word')].map((w) => w.getBoundingClientRect());
    const lines = new Set(boxes.map((b) => Math.round(b.top))).size;
    const clash = boxes.some((a, i) => boxes.some((b, j) => j > i && Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > a.height / 2));
    const tall = title.scrollHeight > lines * parseFloat(getComputedStyle(title).fontSize) * 1.5 + 8;
    if (boxes.length && (clash || tall)) stacked.push(title.textContent.slice(0, 30));
  }
  const width = document.documentElement.clientWidth;
  const clipped = (n) => { for (let p = n.parentElement; p && p !== document.body; p = p.parentElement) { if (getComputedStyle(p).overflowX !== 'visible') return true; } return false; };
  const name = (n) => n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + (typeof n.className === 'string' && n.className ? '.' + n.className.trim().split(/\\s+/).join('.') : '');
  const overflow = [];
  for (const n of document.body.querySelectorAll('*')) {
    const s = getComputedStyle(n);
    if (s.position === 'fixed' && s.pointerEvents === 'none') continue;
    const r = n.getBoundingClientRect();
    if (r.width && (r.right > width + 1 || r.left < -1) && !clipped(n)) overflow.push(name(n));
  }
  const small = [...document.querySelectorAll('a[href], button')].filter((n) => n.checkVisibility() && !n.closest('[hidden]'))
    .map((n) => [n, n.getBoundingClientRect()]).filter(([, r]) => r.width < 43.5 || r.height < 43.5).map(([n, r]) => name(n) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
  const bar = document.getElementById('ca');
  const box = bar && bar.getBoundingClientRect();
  const ca = Boolean(box && bar.checkVisibility() && box.left >= 0 && box.right <= width + 1 && box.top >= 0 && box.bottom <= innerHeight && box.height >= 44);
  const canvas = document.getElementById('field');
  return JSON.stringify({ caBox: box && [box.left, box.top, box.right, box.bottom, box.height, innerWidth, innerHeight, width, scrollY].map(Math.round), width, stacked, overflow: overflow.slice(0, 6), small: small.slice(0, 6), ca, hidden: hidden.slice(0, 6),
    running: document.getAnimations().filter((a) => a.playState === 'running').length,
    canvas: canvas ? getComputedStyle(canvas).display : 'none' });
})()`;

export async function openBrowser() {
  const bin = BROWSERS.find((b) => fs.existsSync(b));
  if (!bin) throw new Error('no Chromium-family browser found; set GENZA_BROWSER');
  let root = '';
  const server = http.createServer((req, res) => {
    const file = path.join(root, decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html'));
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' }[path.extname(file)];
    res.writeHead(200, { 'Content-Type': type || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(fs.readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const profile = path.join(ROOT, '.work', 'headless-' + process.pid);
  fs.mkdirSync(profile, { recursive: true });
  const child = spawn(bin, ['--headless=new', '--remote-debugging-port=0', '--no-first-run', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 80 && !fs.existsSync(portFile); i++) await sleep(250);
  const port = fs.readFileSync(portFile, 'utf8').split('\n')[0];
  const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
  const ws = new WebSocket(pages.find((p) => p.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let id = 0;
  const waiting = new Map();
  const errors = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    waiting.set(++id, (m) => (m.error ? reject(new Error(method + ': ' + m.error.message)) : resolve(m.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setScrollbarsHidden', { hidden: true });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
  const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.value;

  async function load(dir, width, { reduced = false, height = width < 1024 ? 780 : 800 } = {}) {
    root = path.resolve(ROOT, dir);
    errors.length = 0;
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] });
    await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/?w=${width}${reduced ? 'r' : ''}` });
    for (let i = 0; i < 100; i++) {
      await sleep(100);
      if (await evaluate("document.readyState === 'complete' && !!document.getElementById('rows')?.children.length")) break;
    }
    await sleep(500);
  }
  return {
    load,
    evaluate,
    errors,
    async measure(dir, width, options) {
      await load(dir, width, options);
      return { ...JSON.parse(await evaluate(PROBE)), errors: [...errors] };
    },
    async screenshot(file) {
      const shot = await send('Page.captureScreenshot', { format: 'jpeg', quality: 70 });
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
    },
    /* Never waits forever: a browser that has not exited in time is killed with its child processes. */
    async close() {
      const exited = new Promise((r) => { if (child.exitCode !== null) r(true); else child.once('exit', () => r(true)); });
      send('Browser.close').catch(() => {}); // the reply may never arrive, so it is not awaited
      if (!(await Promise.race([exited, sleep(15000).then(() => false)]))) {
        if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f']);
        else child.kill('SIGKILL');
      }
      ws.close();
      server.closeAllConnections();
      server.close();
      await sleep(500);
      try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); } catch { /* left in .work, which is ignored */ }
    },
  };
}
