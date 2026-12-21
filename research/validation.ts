import type { Candle } from '../src/types.js';
import { runWalkForwardBacktest, type BacktestTrade } from '../src/backtest-engine.js';
import type { StrategyOptions } from '../src/strategy.js';
import { averageTrueRange } from '../src/indicators.js';
import { detectSwingPoints } from '../src/structure.js';
import { htfBias } from '../src/filters.js';
import { computeVolumeProfile, dayCandles } from '../src/volume-profile.js';
import { ema, adx } from './regime.js';

/**
 * Lookahead detection (Freqtrade-style truncate test):
 * run the backtest on the FULL dataset and on data TRUNCATED at time T.
 * Every trade entered well before T must be identical in both runs —
 * if a decision at time <= T changes when future candles are removed,
 * the strategy/engine was reading the future.
 * Trades entered within `guardCandles` of T are excluded from comparison
 * because their exit resolution legitimately needs later candles.
 */
export interface LookaheadResult {
  symbol: string;
  truncateAtMs: number;
  comparedTrades: number;
  mismatches: { entryTimeMs: number; full: string; truncated: string }[];
  passed: boolean;
}

const sig = (t: BacktestTrade) =>
  `${t.direction}@${t.entryPrice} sl=${t.stopLoss} tp=${t.takeProfit} ${t.outcome} ${t.rMultiple}R`;

export function lookaheadTest(
  symbol: string,
  structureCandles: Candle[],
  entryCandles: Candle[],
  opts: { truncateFraction?: number; guardCandles?: number; strategyOptions?: StrategyOptions } = {}
): LookaheadResult {
  const fraction = opts.truncateFraction ?? 0.6;
  const guard = opts.guardCandles ?? 96; // maxHoldCandles default
  const cutIdx = Math.floor(entryCandles.length * fraction);
  const truncateAtMs = entryCandles[cutIdx]?.openTimeMs ?? 0;
  const guardStartMs = entryCandles[Math.max(0, cutIdx - guard)]?.openTimeMs ?? 0;

  const full = runWalkForwardBacktest({
    symbol, structureCandles, entryCandles, strategyOptions: opts.strategyOptions
  }).trades.filter((t) => t.entryTimeMs < guardStartMs);

  const truncated = runWalkForwardBacktest({
    symbol,
    structureCandles: structureCandles.filter((c) => c.openTimeMs < truncateAtMs),
    entryCandles: entryCandles.slice(0, cutIdx),
    strategyOptions: opts.strategyOptions
  }).trades.filter((t) => t.entryTimeMs < guardStartMs);

  const mismatches: LookaheadResult['mismatches'] = [];
  const n = Math.max(full.length, truncated.length);
  for (let i = 0; i < n; i++) {
    const f = full[i], t = truncated[i];
    if (!f || !t || f.entryTimeMs !== t.entryTimeMs || sig(f) !== sig(t)) {
      mismatches.push({
        entryTimeMs: (f ?? t)?.entryTimeMs ?? 0,
        full: f ? sig(f) : '(missing)',
        truncated: t ? sig(t) : '(missing)'
      });
    }
  }
  return {
    symbol,
    truncateAtMs,
    comparedTrades: Math.min(full.length, truncated.length),
    mismatches,
    passed: mismatches.length === 0
  };
}

/**
 * Indicator stability / recursive analysis (Freqtrade-style):
 * the same timestamp's indicator values computed with different amounts of
 * history. Large drift means backtest (long history) and live (short
 * history after restart) can disagree on signals from identical prices.
 * Strategy inputs checked: ATR(14), EMA20, ADX(14), HTF bias, prev-day POC,
 * confirmed swing count.
 */
export interface StabilityRow {
  historyCandles: number;
  atr: number;
  ema20: number | null;
  adx: number | null;
  htfBias: string;
  prevDayPoc: number | null;
  swingCount: number;
}

export interface StabilityResult {
  symbol: string;
  atMs: number;
  rows: StabilityRow[];
  /** max relative drift vs the longest-history row, per indicator */
  maxDriftPct: Record<string, number | null>;
  biasStable: boolean;
}

export function indicatorStability(
  symbol: string,
  structureCandles: Candle[],
  entryCandles: Candle[],
  historyLengths: number[] = [100, 320, 1000, 3000]
): StabilityResult {
  const atMs = entryCandles[entryCandles.length - 1].openTimeMs + 15 * 60 * 1000;
  const closedStructure = structureCandles.filter((c) => c.openTimeMs + 4 * 3600e3 <= atMs);
  const rows: StabilityRow[] = historyLengths
    .filter((n) => n <= entryCandles.length)
    .map((n) => {
      const slice = entryCandles.slice(-n);
      const structureSlice = closedStructure.slice(-Math.max(30, Math.floor(n / 16)));
      return {
        historyCandles: n,
        atr: Number(averageTrueRange(slice, 14).toFixed(6)),
        ema20: ema(slice.map((c) => c.close), 20),
        adx: adx(slice.slice(-200), 14),
        htfBias: htfBias(structureSlice),
        prevDayPoc: computeVolumeProfile(dayCandles(slice, atMs, -1))?.poc ?? null,
        swingCount: detectSwingPoints(structureSlice, 3).length
      };
    });
  const base = rows[rows.length - 1];
  const drift = (get: (r: StabilityRow) => number | null): number | null => {
    const b = base ? get(base) : null;
    if (b === null || b === 0) return null;
    let max = 0;
    for (const r of rows) {
      const v = get(r);
      if (v !== null) max = Math.max(max, Math.abs((v - b) / b) * 100);
    }
    return Number(max.toFixed(3));
  };
  return {
    symbol,
    atMs,
    rows,
    maxDriftPct: {
      atr: drift((r) => r.atr),
      ema20: drift((r) => r.ema20),
      adx: drift((r) => r.adx),
      prevDayPoc: drift((r) => r.prevDayPoc)
    },
    biasStable: rows.every((r) => r.htfBias === base?.htfBias)
  };
}
