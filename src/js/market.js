/* Data layer. No DOM access, and nothing here reads the contract-address record. */
(function (root) {
  const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(+v) ? null : +v);
  const httpsUrl = (u) => (typeof u === 'string' && /^https:\/\//.test(u) ? u : null);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  async function getJson(url, { fetcher = root.fetch.bind(root), tries = 3, base = 1000, timeout = 10000, sleep = wait } = {}) {
    for (let attempt = 0; ; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeout);
      try {
        const res = await fetcher(url, { signal: ctrl.signal });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return await res.json();
      } catch (err) {
        if (attempt + 1 >= tries) throw err;
        await sleep(base * 2 ** attempt);
      } finally {
        clearTimeout(timer);
      }
    }
  }

  function topSolana(list, limit = 10) {
    const best = new Map();
    for (const item of Array.isArray(list) ? list : []) {
      if (!item || item.chainId !== 'solana' || typeof item.tokenAddress !== 'string') continue;
      const total = num(item.totalAmount) || 0;
      if (!best.has(item.tokenAddress) || total > best.get(item.tokenAddress)) best.set(item.tokenAddress, total);
    }
    return [...best].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([address]) => address);
  }

  function pickPair(pairs, address) {
    const own = (Array.isArray(pairs) ? pairs : []).filter((p) => p && p.baseToken && p.baseToken.address === address);
    return own.sort((a, b) => (num(b.volume && b.volume.h24) || 0) - (num(a.volume && a.volume.h24) || 0))[0] || null;
  }

  function toRow(address, pair) {
    return {
      address,
      symbol: (pair && pair.baseToken.symbol) || null,
      name: (pair && pair.baseToken.name) || null,
      logo: httpsUrl(pair && pair.info && pair.info.imageUrl),
      url: httpsUrl(pair && pair.url),
      price: num(pair && pair.priceUsd),
      change: num(pair && pair.priceChange && pair.priceChange.h24),
      volume: num(pair && pair.volume && pair.volume.h24),
      liquidity: num(pair && pair.liquidity && pair.liquidity.usd),
    };
  }

  /* One poll. Throws if the leaderboard fails; a single failed token keeps its last good row. */
  async function loadBoard(source, previous = [], options) {
    const addresses = topSolana(await getJson(source.boostsUrl, options));
    if (!addresses.length) throw new Error('empty leaderboard');
    const old = new Map(previous.map((r) => [r.address, r]));
    return Promise.all(addresses.map(async (address) => {
      try {
        const pair = pickPair(await getJson(source.tokenUrl + address, options), address);
        if (!pair) throw new Error('no pair');
        return toRow(address, pair);
      } catch (err) {
        const last = old.get(address);
        return last ? { ...last, stale: true } : { ...toRow(address, null), error: true };
      }
    }));
  }

  /* Delay before the next cycle: steady when healthy, 5s doubling up to the poll period after failures. */
  const nextDelay = (failures, period = 60000) => (failures ? Math.min(period, 5000 * 2 ** (failures - 1)) : period);

  root.GenzaMarket = { getJson, topSolana, pickPair, toRow, loadBoard, nextDelay, num, httpsUrl };
})(globalThis);
