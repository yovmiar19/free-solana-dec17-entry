# Aurora Snap-Back Core

[![make.fun](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/yovmiar19/free-solana-dec17-entry/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/yovmiar19/free-solana-dec17-entry/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e)

Deterministic hourly Solana trading bot for the make.fun
[Free Solana Hourly Bars Sprint](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e)
(`solana-bars-1h` template, `agent-fun/bars-replay/v1` protocol).

## Strategy

Three long-only sleeves (see [STRATEGY.md](STRATEGY.md) for detail):

1. **Core basket** — buy every priced symbol at ~4% of equity on the first
   tradable bar (~28% invested) for upside participation.
2. **Snap-back dip sleeve** — buy symbols down hard over 6h/12h/24h
   (multi-scale oversold), ranked by normalised dip depth, ~23% of equity
   each, max 3 concurrent, with a 12-bar re-entry cooldown per symbol.
3. **Trend sleeve** — if cash is idle and the market is up strongly over 12h,
   buy the two strongest symbols.

Mechanical exits: +3% take-profit (+4% trend), −5.5% stop-loss, 24h/18h time
stops on dip/trend trades. A late guardrail sleeve guarantees the
minimum-trades rule in flat windows.

## Run

`main.ts` runs on Node 22.18+ with no dependencies; `vendor/makefun-bars.ts`
is the make.fun bars SDK shim. The grader runs `node main.ts` and speaks the
bars-replay line protocol on stdin/stdout.

## License

MIT — see [LICENSE](LICENSE).
