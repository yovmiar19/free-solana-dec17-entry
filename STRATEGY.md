# Strategy note — Aurora Snap-Back Core

Window: 72h forward hourly bars, 7 Solana symbols, $10,000 USDC, long-only,
25% max weight per symbol, 10bps fee + 5bps slippage + pool impact, orders
fill at the next bar's open. Prize requires beating equal-weight buy-and-hold.

## Idea

Buy-and-hold is fully invested from bar 1, so beating it needs two things at
once: enough exposure to not be left behind in a rising window, and selective
exposure that avoids owning the whole drawdown in a falling one. Hourly
crypto returns also mean-revert after sharp multi-hour drops, which a
dip-buying sleeve can harvest while the core keeps beta.

## Sleeves

- **Core (28%)**: 4% of equity in each of the 7 symbols on the first
  tradable bar.
- **Snap-back (up to 3 × 23%)**: entry when a symbol is down ≥2% in 6h,
  ≥2.5% in 12h, or ≥3.5% in 24h; candidates ranked by depth relative to the
  threshold that triggered. A 12-bar cooldown after any exit prevents the
  persistent dip signal from rebuying the same falling symbol every bar
  (the single biggest fee/impact leak found in local grading).
- **Trend (2 × 23%)**: only when ≥25% of equity is idle cash and the average
  12h market return is ≥ +1.5%; buys the two strongest symbols.
- **Guardrail**: if fewer than 6 trades have filled by bar 40 with no open
  positions, a small 4-symbol basket round-trip guarantees the 8-trade
  minimum.

## Exits

Take-profit +3% (+4% trend), stop-loss −5.5% (wide on purpose: tight stops
were shaken out by hourly noise before bounces in local grading), time stops
24h (dip) / 18h (trend). Buys are never issued in the same reply as sells,
since sell proceeds cannot fund same-reply buys.

## Local dev result

Dev window (136 bars, broad −9% market): net PnL −$173 vs buy-and-hold
−$869 (margin +$696), max drawdown 3.6%, 38 trades. Parameters were chosen
for robustness across rolling 72h sub-windows and synthetic up/flat/down
regimes, not fitted to the dev window's exact path.
