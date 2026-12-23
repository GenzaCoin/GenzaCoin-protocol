# Genza

**Loud tokens, one quiet screen.**

[![Live site](https://img.shields.io/badge/live-genza.fun-blue)](https://genza.fun)
![Chain](https://img.shields.io/badge/chain-Solana-blue)

**Contract address:** `pending release`

## Overview

Genza is a single-page market board for Solana. It reads DexScreener's boost leaderboard, keeps the Solana entries, and shows price, 24-hour change, volume and liquidity for the biggest spenders. A boost is paid promotion, so a high rank says nothing about quality.

## Features

- Live board and ticker, refreshed every 60 seconds and paused while the tab is hidden
- Pinned Genza row, inert until a contract address is published
- Retry with exponential backoff; the last good figures stay up if a refresh fails
- Full motion set with an instant fallback for reduced-motion users
- Static output, no backend, no wallet connection

## Develop

```sh
npm install
npm run build   # writes dist/
npm test        # gates for both contract-address branches
node scripts/serve.mjs dist 4173
```

Every external fact lives in `src/register.json` as `stated`, `absent` or `unconfirmed`. To publish the contract address, set `ca` to `{ "state": "stated", "value": "<mint>" }` and rebuild. Social links work the same way with a `url`.

## Links

- Site: https://genza.fun
- X: not published
- GitHub: not published
- Whitepaper: [docs/whitepaper.md](docs/whitepaper.md)
