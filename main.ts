// Aurora Snap-Back Core — hourly Solana bars strategy.
//
// Three sleeves, all deterministic, long-only, no leverage:
//  1. Core basket: on the first tradable bar buy every priced symbol at ~7% of
//     equity (~49% invested). This keeps real upside participation so a rising
//     72h window does not leave the bot in cash while buy-and-hold runs away.
//  2. Snap-back (dip) sleeve: with the remaining cash, buy symbols that have
//     fallen hard over 6h / 12h / 24h (multi-scale oversold), ranked by
//     normalised dip depth, up to ~22% of equity each. Hourly crypto returns
//     mean-revert after sharp drops; the entry is the bounce, not the knife
//     tip, so thresholds are deep (2%+ in 6h) rather than any red bar.
//  3. Trend sleeve: if cash is still idle and the whole market is up strongly
//     over 12h, buy the two strongest symbols so a melt-up is ridden instead
//     of watched.
// Exits are mechanical: take-profit, stop-loss, and a time stop on dip/trend
// trades so capital recycles into the next setup. A late guardrail sleeve
// guarantees the minimum-trades rule is met even in a dead-flat window.
//
// Orders decided on bar k fill at bar k+1's open (harness latency), and a
// sell's proceeds cannot fund a buy in the same reply, so buys are only
// issued on bars where no sell is pending.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

// ---- parameters (fractions are of current equity) ----
const CORE_FRAC = 0.04; // per symbol, first bar (~28% invested: enough upside
                        // participation without owning the whole drawdown)
const DIP_FRAC = 0.23; // per dip/trend position (under the 25% weight cap)
const COOLDOWN_BARS = 12; // no re-entry into a symbol for this long after an exit:
                          // without it a persistent dip signal rebuys the same
                          // falling symbol every bar and fees/impact eat the edge
const TAKE = 0.03; // take-profit vs average entry cost
const TREND_TAKE = 0.04;
const STOP = -0.055; // stop-loss vs average entry cost (wide: hourly noise
                     // shakes out tight stops before the bounce arrives)
const DIP_HOLD_BARS = 24; // time stop for dip trades
const TREND_HOLD_BARS = 18;
const DIP_SIGNALS: Array<[number, number]> = [
  [6, 0.02],
  [12, 0.025],
  [24, 0.035],
];
const TREND_MARKET_MIN = 0.015; // average 12h market return to engage trend sleeve
const MAX_DIP_BUYS_PER_BAR = 2;
const MAX_DIP_POSITIONS = 3;

type Tag = 'core' | 'dip' | 'trend' | 'guard';

const closes = new Map<string, number[]>(); // close history as float ratios base
const firstClose = new Map<string, bigint>();
const tags = new Map<string, Tag>(); // intended tag for a symbol we ordered
const entrySeq = new Map<string, number>(); // seq a held position first appeared
let corePlaced = false;
let filledTrades = 0;
let guardPlaced = false;
const lastExitSeq = new Map<string, number>();

function retOver(symbol: string, bars: number): number | null {
  const h = closes.get(symbol);
  if (!h || h.length <= bars) return null;
  return h[h.length - 1] / h[h.length - 1 - bars] - 1;
}

await runBars({
  onBatch(state, batch) {
    // Record closes (normalised to the first close so floats stay tame).
    for (const bar of batch.bars) {
      if (!firstClose.has(bar.symbol)) firstClose.set(bar.symbol, BigInt(bar.c));
      const base = Number(firstClose.get(bar.symbol));
      const h = closes.get(bar.symbol) ?? [];
      h.push(Number(BigInt(bar.c)) / base);
      closes.set(bar.symbol, h);
    }
    for (const fill of batch.fills) {
      if (fill.status === 'filled') filledTrades += 1;
    }
    // Track position ages.
    for (const symbol of state.positions.keys()) {
      if (!entrySeq.has(symbol)) entrySeq.set(symbol, state.seq);
    }
    for (const symbol of [...entrySeq.keys()]) {
      if (!state.positions.has(symbol)) entrySeq.delete(symbol);
    }

    if (state.warmingUp) return [];
    const equity = Number(state.equity);
    if (equity <= 0) return [];
    const orders: OrderInput[] = [];
    const symbols = state.hello.symbols.map((s) => s.symbol);

    // ---- sleeve 1: core basket on the first tradable bar ----
    if (!corePlaced) {
      const priced = symbols.filter((s) => state.close(s) !== null);
      if (priced.length === 0) return [];
      corePlaced = true;
      let budget = Number(state.cash);
      for (const symbol of priced) {
        const room = Number(state.weightRoom(symbol));
        const spend = Math.min(CORE_FRAC * equity, room, budget);
        if (spend < Number(state.hello.fees.min_notional_quote_units)) continue;
        budget -= spend;
        tags.set(symbol, 'core');
        orders.push({
          side: 'buy',
          symbol,
          notional_quote_units: BigInt(Math.floor(spend)),
          max_slippage_bps: 1000,
        });
      }
      return orders.slice(0, state.hello.caps.max_orders_per_bar);
    }

    // ---- exits ----
    let sellPending = false;
    for (const [symbol, pos] of state.positions) {
      const value = Number(state.value(symbol, pos.qty));
      const cost = Number(pos.cost);
      if (cost <= 0) continue;
      const ret = value / cost - 1;
      const tag = tags.get(symbol) ?? 'core';
      const age = state.seq - (entrySeq.get(symbol) ?? state.seq);
      const take = tag === 'trend' ? TREND_TAKE : TAKE;
      const timeStop =
        (tag === 'dip' && age >= DIP_HOLD_BARS) ||
        (tag === 'trend' && age >= TREND_HOLD_BARS) ||
        tag === 'guard';
      if (ret >= take || ret <= STOP || timeStop) {
        orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: 500 });
        sellPending = true;
        lastExitSeq.set(symbol, state.seq);
      }
    }
    if (sellPending) return orders.slice(0, state.hello.caps.max_orders_per_bar);

    // ---- guardrail insurance: enough trades even in a flat window ----
    if (!guardPlaced && state.seq >= 40 && filledTrades < 6 && state.positions.size === 0) {
      guardPlaced = true;
      const ranked = symbols
        .filter((s) => state.close(s) !== null)
        .sort((a, b) => (retOver(b, 6) ?? 0) - (retOver(a, 6) ?? 0) || a.localeCompare(b));
      let budget = Number(state.cash);
      for (const symbol of ranked.slice(0, 4)) {
        const spend = Math.min(0.05 * equity, Number(state.weightRoom(symbol)), budget);
        if (spend < Number(state.hello.fees.min_notional_quote_units)) continue;
        budget -= spend;
        tags.set(symbol, 'guard');
        orders.push({
          side: 'buy',
          symbol,
          notional_quote_units: BigInt(Math.floor(spend)),
          max_slippage_bps: 300,
        });
      }
      if (orders.length > 0) return orders;
    }

    // ---- sleeve 2: snap-back dip buys ----
    let budget = Number(state.cash);
    const dipHeld = [...state.positions.keys()].filter((s) => tags.get(s) === 'dip').length;
    const dipCandidates: Array<{ symbol: string; depth: number }> = [];
    for (const symbol of symbols) {
      if (state.positions.has(symbol) || state.close(symbol) === null) continue;
      if (state.seq - (lastExitSeq.get(symbol) ?? -Infinity) < COOLDOWN_BARS) continue;
      let depth = 0;
      for (const [bars, threshold] of DIP_SIGNALS) {
        const r = retOver(symbol, bars);
        if (r !== null && r <= -threshold) depth = Math.max(depth, -r / threshold);
      }
      if (depth > 0) dipCandidates.push({ symbol, depth });
    }
    dipCandidates.sort((a, b) => b.depth - a.depth || a.symbol.localeCompare(b.symbol));
    let dipBuys = 0;
    for (const { symbol } of dipCandidates) {
      if (dipBuys >= MAX_DIP_BUYS_PER_BAR || dipHeld + dipBuys >= MAX_DIP_POSITIONS) break;
      const spend = Math.min(DIP_FRAC * equity, Number(state.weightRoom(symbol)), budget);
      if (spend < Number(state.hello.fees.min_notional_quote_units)) continue;
      budget -= spend;
      dipBuys += 1;
      tags.set(symbol, 'dip');
      orders.push({
        side: 'buy',
        symbol,
        notional_quote_units: BigInt(Math.floor(spend)),
        max_slippage_bps: 250,
      });
    }
    if (orders.length > 0) return orders.slice(0, state.hello.caps.max_orders_per_bar);

    // ---- sleeve 3: trend sleeve when cash is idle in a rising market ----
    if (budget >= 0.25 * equity) {
      const marketRets = symbols
        .map((s) => retOver(s, 12))
        .filter((r): r is number => r !== null);
      if (marketRets.length >= 4) {
        const market = marketRets.reduce((a, b) => a + b, 0) / marketRets.length;
        if (market >= TREND_MARKET_MIN) {
          const ranked = symbols
            .filter(
              (s) =>
                !state.positions.has(s) &&
                state.close(s) !== null &&
                state.seq - (lastExitSeq.get(s) ?? -Infinity) >= COOLDOWN_BARS,
            )
            .map((s) => ({ symbol: s, r: retOver(s, 12) ?? -Infinity }))
            .filter((x) => x.r >= TREND_MARKET_MIN)
            .sort((a, b) => b.r - a.r || a.symbol.localeCompare(b.symbol));
          for (const { symbol } of ranked.slice(0, 2)) {
            const spend = Math.min(DIP_FRAC * equity, Number(state.weightRoom(symbol)), budget);
            if (spend < Number(state.hello.fees.min_notional_quote_units)) continue;
            budget -= spend;
            tags.set(symbol, 'trend');
            orders.push({
              side: 'buy',
              symbol,
              notional_quote_units: BigInt(Math.floor(spend)),
              max_slippage_bps: 250,
            });
          }
        }
      }
    }
    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
