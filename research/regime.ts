import type { Candle } from '../src/types.js';
import type { BacktestTrade } from '../src/backtest-engine.js';
import { averageTrueRange } from '../src/indicators.js';
import { groupMetrics, type TradeMetrics } from './metrics.js';

/**
 * Market-regime TAGGING only (2026-12-21 research engine). Tags are recorded
 * per trade so expectancy can be broken down by regime afterwards.
 * Nothing here filters or blocks a trade — "observe first, filter later":
 * a hardcoded ADX cutoff before measuring would be overfitting.
 * All inputs use candles strictly before the trade entry time.
 */

export type Regime = 'STRONG_TREND' | 'WEAK_TREND' | 'SIDEWAYS' | 'UNKNOWN';

export interface RegimeTag {
  regime: Regime;
  /** ADX(14) on entry-timeframe candles before entry, null if too little data */
  adx: number | null;
  atr: number;
  /** ATR percentile vs the prior ~30 days of ATR values (0-100) */
  atrPercentile: number | null;
  /** EMA20 slope per candle, normalised by ATR */
  emaSlopeAtr: number | null;
  trendDirection: 'UP' | 'DOWN' | 'FLAT';
}

export interface TaggedTrade extends BacktestTrade {
  regimeTag: RegimeTag;
}

/** Wilder ADX. Returns null with fewer than 2*period+1 candles. */
export function adx(candles: Candle[], period = 14): number | null {
  if (candles.length < 2 * period + 1) return null;
  let trSum = 0, plusDmSum = 0, minusDmSum = 0;
  const dxValues: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i], p = candles[i - 1];
    const tr = Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
    const up = c.high - p.high;
    const down = p.low - c.low;
    const plusDm = up > down && up > 0 ? up : 0;
    const minusDm = down > up && down > 0 ? down : 0;
    if (i <= period) {
      trSum += tr; plusDmSum += plusDm; minusDmSum += minusDm;
      continue;
    }
    trSum = trSum - trSum / period + tr;
    plusDmSum = plusDmSum - plusDmSum / period + plusDm;
    minusDmSum = minusDmSum - minusDmSum / period + minusDm;
    if (trSum <= 0) continue;
    const plusDi = (plusDmSum / trSum) * 100;
    const minusDi = (minusDmSum / trSum) * 100;
    const denom = plusDi + minusDi;
    if (denom > 0) dxValues.push((Math.abs(plusDi - minusDi) / denom) * 100);
  }
  if (dxValues.length < period) return null;
  // Wilder smoothing of DX over the last `period` values (simple mean seed is
  // adequate for a research tag; documented approximation).
  let value = dxValues.slice(0, period).reduce((s, v) => s + v, 0) / period;
  for (let i = period; i < dxValues.length; i++) {
    value = (value * (period - 1) + dxValues[i]) / period;
  }
  return Number(value.toFixed(2));
}

export function ema(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let e = values.slice(0, period).reduce((s, v) => s + v, 0) / period;
  for (let i = period; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

/** Percentile (0-100) of `value` within `samples`. */
export function percentileOf(value: number, samples: number[]): number | null {
  if (samples.length < 10) return null;
  const below = samples.filter((s) => s < value).length;
  return Number(((below / samples.length) * 100).toFixed(1));
}

/**
 * Tag the regime at `entryTimeMs` using only entry candles that closed
 * before it. Thresholds are descriptive labels for breakdowns, NOT filters:
 * ADX >= 25 strong trend, 20-25 weak trend, < 20 sideways.
 */
export function tagRegime(entryCandles: Candle[], entryTimeMs: number): RegimeTag {
  const before = entryCandles.filter((c) => c.openTimeMs + 15 * 60 * 1000 <= entryTimeMs);
  const atr = averageTrueRange(before, 14);
  const adxValue = adx(before.slice(-200), 14);

  // ATR percentile: ATR sampled every 4 candles over the prior ~30 days.
  const atrSamples: number[] = [];
  for (let end = Math.max(20, before.length - 2880); end < before.length; end += 4) {
    const v = averageTrueRange(before.slice(Math.max(0, end - 60), end), 14);
    if (v > 0) atrSamples.push(v);
  }

  const closes = before.map((c) => c.close);
  const emaNow = ema(closes, 20);
  const emaBefore = ema(closes.slice(0, -10), 20);
  const emaSlopeAtr = emaNow !== null && emaBefore !== null && atr > 0
    ? Number((((emaNow - emaBefore) / 10) / atr).toFixed(4))
    : null;

  const regime: Regime = adxValue === null ? 'UNKNOWN'
    : adxValue >= 25 ? 'STRONG_TREND'
    : adxValue >= 20 ? 'WEAK_TREND'
    : 'SIDEWAYS';

  return {
    regime,
    adx: adxValue,
    atr: Number(atr.toFixed(6)),
    atrPercentile: percentileOf(atr, atrSamples),
    emaSlopeAtr,
    trendDirection: emaSlopeAtr === null ? 'FLAT' : emaSlopeAtr > 0.01 ? 'UP' : emaSlopeAtr < -0.01 ? 'DOWN' : 'FLAT'
  };
}

export function tagTrades(trades: BacktestTrade[], entryCandles: Candle[]): TaggedTrade[] {
  return trades.map((t) => ({ ...t, regimeTag: tagRegime(entryCandles, t.entryTimeMs) }));
}

export interface RegimeBreakdown {
  byRegime: Record<string, TradeMetrics>;
  byVolatility: Record<string, TradeMetrics>;
  byDirection: Record<string, TradeMetrics>;
}

export function regimeBreakdown(trades: TaggedTrade[]): RegimeBreakdown {
  return {
    byRegime: groupMetrics(trades, (t) => t.regimeTag.regime),
    byVolatility: groupMetrics(trades, (t) => {
      const p = t.regimeTag.atrPercentile;
      return p === null ? 'ATR_UNKNOWN' : p >= 75 ? 'ATR_HIGH' : p <= 25 ? 'ATR_LOW' : 'ATR_MID';
    }),
    byDirection: groupMetrics(trades, (t) => t.direction)
  };
}
