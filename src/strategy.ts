import type { Candle, LiquiditySignal, SwingPoint } from './types.js';
import { detectSwingPoints, unsweptSwings } from './structure.js';
import { findSweep } from './sweep.js';
import { findReaction } from './reaction.js';
import { averageTrueRange, minStopDistance, stopBuffer } from './indicators.js';
import { htfBias, isCounterTrend, type HtfBias } from './filters.js';

const MIN_RISK_REWARD = 1.5;

export interface StrategyOptions {
  /** ATR multiple used as buffer beyond the sweep wick (default 0.15) */
  stopBufferAtrMultiple?: number;
  /** Reaction candle must be within this many candles of the latest closed candle (default 2). Set Infinity to disable (backtest slices data, so it stays fresh anyway). */
  maxReactionAgeCandles?: number;
  /** Reject if latest close is farther than this fraction of R from entry (default 0.3) */
  maxEntryDriftR?: number;
  /** 'reject' counter-trend signals, 'label' them, or 'off' (default 'label') */
  htfMode?: 'reject' | 'label' | 'off';
}

export interface StrategyInput {
  symbol: string;
  structureCandles: Candle[]; // 4H, closed candles only
  entryCandles: Candle[]; // 15m, closed candles only
  alreadySweptOpenTimesMs?: Set<number>;
  nowMs: number;
  options?: StrategyOptions;
}

/**
 * Liquidity-sweep reversal, v2:
 *  1. 4H swing highs/lows ("resting liquidity"), engineered = respected 2+ times.
 *  2. 15m sweep (wick through, close back inside) + pin-bar/engulfing reaction.
 *  3. Freshness: reaction must be recent and price must still be near entry —
 *     v1 could alert on a sweep from many hours ago at a stale entry price.
 *  4. Stop beyond the sweep wick + ATR buffer (v1 used a fixed 0.0002, which
 *     is ~2 pips on EUR/USD but effectively zero on gold), with a per-symbol
 *     minimum stop distance.
 *  5. Target: nearest opposite engineered swing clearing 1.5R.
 *  6. HTF bias check: counter-trend signals are labelled or rejected.
 */
export function runLiquidityStrategy(input: StrategyInput): LiquiditySignal | null {
  const { symbol, structureCandles, entryCandles, nowMs } = input;
  const opts = input.options ?? {};
  const maxAge = opts.maxReactionAgeCandles ?? 2;
  const maxDriftR = opts.maxEntryDriftR ?? 0.3;
  const htfMode = opts.htfMode ?? 'label';
  const swept = input.alreadySweptOpenTimesMs ?? new Set<number>();
  if (entryCandles.length === 0) return null;

  const swings = detectSwingPoints(structureCandles, 3);
  const candidates = unsweptSwings(swings, swept);
  const bias: HtfBias = htfMode === 'off' ? 'NEUTRAL' : htfBias(structureCandles);
  const atr = averageTrueRange(entryCandles, 14);
  const buffer = stopBuffer(symbol, atr, opts.stopBufferAtrMultiple ?? 0.15);
  const minStop = minStopDistance(symbol);
  const lastClose = entryCandles[entryCandles.length - 1].close;

  for (const swing of candidates) {
    // Only look for sweeps in the recent window: a sweep older than the
    // reaction window + freshness allowance can never produce a fresh signal.
    const searchFrom = Math.max(0, entryCandles.length - (maxAge + 5));
    const sweepEvent = findSweep(entryCandles, swing, Number.isFinite(searchFrom) ? searchFrom : 0);
    if (!sweepEvent) continue;

    const direction = swing.kind === 'HIGH' ? 'DOWN' : 'UP';
    const counter = isCounterTrend(direction, bias);
    if (counter && htfMode === 'reject') continue;

    const reactionIdx = findReaction(entryCandles, sweepEvent.sweepCandleIndex, direction, 3);
    if (reactionIdx === null) continue;

    // Freshness: reaction candle must be within the last `maxAge` closed candles.
    if (entryCandles.length - 1 - reactionIdx > maxAge) continue;

    const entryPrice = entryCandles[reactionIdx].close;
    let stopLoss = direction === 'UP' ? sweepEvent.sweepExtreme - buffer : sweepEvent.sweepExtreme + buffer;
    // Enforce minimum stop distance (spread/noise floor per symbol).
    if (Math.abs(entryPrice - stopLoss) < minStop) {
      stopLoss = direction === 'UP' ? entryPrice - minStop : entryPrice + minStop;
    }
    const riskDistance = Math.abs(entryPrice - stopLoss);
    if (riskDistance <= 0) continue;

    // Price must not have run away from the entry already.
    if (Math.abs(lastClose - entryPrice) > maxDriftR * riskDistance) continue;

    const oppositeKind = swing.kind === 'HIGH' ? 'LOW' : 'HIGH';
    const targets = pickOppositeTargets(swings, oppositeKind, entryPrice, direction);
    const target = selectTargetByMinRR(targets, entryPrice, riskDistance);
    if (!target) continue;

    return {
      type: 'ENTRY_READY',
      symbol,
      direction,
      entryPrice,
      stopLoss,
      takeProfit: target.price,
      targetSwing: target,
      sweptSwing: swing,
      sweepCandleIndex: sweepEvent.sweepCandleIndex,
      reactionCandleIndex: reactionIdx,
      createdAtMs: nowMs,
      htfBias: bias,
      counterTrend: counter,
      atr,
      stopBufferUsed: buffer
    };
  }
  return null;
}

function pickOppositeTargets(
  swings: SwingPoint[],
  oppositeKind: 'HIGH' | 'LOW',
  fromPrice: number,
  direction: 'UP' | 'DOWN'
): SwingPoint[] {
  const pool = swings.filter((s) => s.kind === oppositeKind && s.engineered);
  if (direction === 'UP') {
    return pool.filter((s) => s.price > fromPrice).sort((a, b) => a.price - b.price);
  }
  return pool.filter((s) => s.price < fromPrice).sort((a, b) => b.price - a.price);
}

export function selectTargetByMinRR(targets: SwingPoint[], entryPrice: number, riskDistance: number): SwingPoint | undefined {
  if (riskDistance <= 0) return undefined;
  return targets.find((t) => Math.abs(t.price - entryPrice) / riskDistance >= MIN_RISK_REWARD);
}
