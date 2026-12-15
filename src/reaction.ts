import type { Candle, Direction } from './types.js';

function isBullishEngulfing(prev: Candle, cur: Candle): boolean {
  return cur.close > cur.open && prev.close < prev.open && cur.close >= prev.open && cur.open <= prev.close;
}
function isBearishEngulfing(prev: Candle, cur: Candle): boolean {
  return cur.close < cur.open && prev.close > prev.open && cur.close <= prev.open && cur.open >= prev.close;
}
function isBullishPinBar(c: Candle): boolean {
  const body = Math.abs(c.close - c.open);
  const lowerWick = Math.min(c.open, c.close) - c.low;
  const range = c.high - c.low;
  return range > 0 && lowerWick >= body * 2 && lowerWick / range > 0.6;
}
function isBearishPinBar(c: Candle): boolean {
  const body = Math.abs(c.close - c.open);
  const upperWick = c.high - Math.max(c.open, c.close);
  const range = c.high - c.low;
  return range > 0 && upperWick >= body * 2 && upperWick / range > 0.6;
}

/**
 * Looks for a reversal reaction within `maxBars` candles after a sweep.
 * direction = 'UP' means we're looking for a BULLISH reaction (after a LOW
 * was swept); 'DOWN' means a BEARISH reaction (after a HIGH was swept).
 */
export function findReaction(
  candles: Candle[],
  sweepCandleIndex: number,
  direction: Direction,
  maxBars = 3
): number | null {
  for (let i = sweepCandleIndex; i < Math.min(candles.length, sweepCandleIndex + 1 + maxBars); i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    if (direction === 'UP') {
      if (isBullishPinBar(cur)) return i;
      if (prev && isBullishEngulfing(prev, cur)) return i;
    } else {
      if (isBearishPinBar(cur)) return i;
      if (prev && isBearishEngulfing(prev, cur)) return i;
    }
  }
  return null;
}

/**
 * MSS / CHOCH confirmation (v3): after a sweep, price must CLOSE through
 * the minor swing that led into the sweep — the last lower-high before a
 * low sweep (for a BUY) or last higher-low before a high sweep (SELL).
 * Pin bar / engulfing alone was too weak (backtest 2026-12-15: 12.9% win).
 * Returns the confirmation candle index, or null.
 */
export function findMssConfirmation(
  candles: Candle[],
  sweepCandleIndex: number,
  direction: Direction,
  maxBars = 6
): number | null {
  // Reference minor swing: extreme of the 3 candles before the sweep candle,
  // falling back to the sweep candle's own opposite extreme if none exist.
  const pre = candles.slice(Math.max(0, sweepCandleIndex - 3), sweepCandleIndex);
  const sweep = candles[sweepCandleIndex];
  if (!sweep) return null;
  const reference =
    direction === 'UP'
      ? pre.length ? Math.max(...pre.map((c) => c.high)) : sweep.high
      : pre.length ? Math.min(...pre.map((c) => c.low)) : sweep.low;
  const end = Math.min(candles.length, sweepCandleIndex + 1 + maxBars);
  for (let i = sweepCandleIndex; i < end; i++) {
    const c = candles[i];
    if (direction === 'UP' && c.close > reference) return i;
    if (direction === 'DOWN' && c.close < reference) return i;
  }
  return null;
}
