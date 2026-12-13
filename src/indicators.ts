import type { Candle } from './types.js';

/** Average True Range over the last `period` candles. */
export function averageTrueRange(candles: Candle[], period = 14): number {
  if (candles.length < 2) return 0;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prevClose = candles[i - 1].close;
    trs.push(Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose)));
  }
  const window = trs.slice(-period);
  return window.reduce((s, v) => s + v, 0) / window.length;
}

/**
 * Minimum sensible stop distance per symbol (price units).
 * EUR/USD & GBP/USD: 8 pips. XAU/USD: $1.50. JPY pairs: 8 pips (0.08).
 * Anything tighter is inside normal spread/noise for these instruments.
 */
export function minStopDistance(symbol: string): number {
  const s = symbol.toUpperCase();
  if (s.includes('XAU')) return 1.5;
  if (s.includes('XAG')) return 0.08;
  if (s.includes('JPY')) return 0.08;
  return 0.0008;
}

/**
 * Stop buffer beyond the sweep wick: ATR-based so gold gets a real buffer
 * (the v1 bug was a fixed 0.0002 for every symbol — ~2 pips on EUR/USD but
 * effectively zero on gold). Falls back to a per-symbol floor when ATR is
 * unavailable (too few candles).
 */
export function stopBuffer(symbol: string, atr: number, atrMultiple = 0.15): number {
  const floor = minStopDistance(symbol) * 0.25;
  if (!Number.isFinite(atr) || atr <= 0) return floor;
  return Math.max(atr * atrMultiple, floor);
}
