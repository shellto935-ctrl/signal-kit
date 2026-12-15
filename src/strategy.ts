import type { Candle, LiquiditySignal, SwingPoint } from './types.js';
import { detectSwingPoints, unsweptSwings } from './structure.js';
import { findSweep } from './sweep.js';
import { findReaction, findMssConfirmation } from './reaction.js';
import { averageTrueRange, minStopDistance, stopBuffer } from './indicators.js';
import { htfBias, isCounterTrend, type HtfBias } from './filters.js';
import { computeVolumeProfile, dayCandles, dayZones, pocFlipBias } from './volume-profile.js';

export interface StrategyOptions {
  /** ATR multiple used as buffer beyond the sweep wick (default 0.15) */
  stopBufferAtrMultiple?: number;
  /** Reaction candle must be within this many candles of the latest closed candle (default 2). Set Infinity to disable (backtest slices data, so it stays fresh anyway). */
  maxReactionAgeCandles?: number;
  /** Reject if latest close is farther than this fraction of R from entry (default 0.3) */
  maxEntryDriftR?: number;
  /** 'reject' counter-trend signals, 'label' them, or 'off' (default 'label') */
  htfMode?: 'reject' | 'label' | 'off';
  /** v3: minimum risk:reward (default 2.0 — money-management rule) */
  minRiskReward?: number;
  /** v3: cap take-profit at this R even if the target swing is farther (default 3.0; Infinity = no cap) */
  maxRiskReward?: number;
  /** v3: require MSS/CHOCH close through the minor swing after the sweep (default true) */
  requireMss?: boolean;
  /** v3: require the swept level to sit near POC / LVN / day or prev-day high-low (default false; V3 preset turns it on) */
  requireZoneConfluence?: boolean;
  /** v3: reject signals fighting the POC-flip bias (default false; V3 preset turns it on) */
  usePocFlipBias?: boolean;
}

/** v3 preset: Robin Sir rules adapted to the user's caps (see docs/robin-sir). */
export const V3_OPTIONS: StrategyOptions = {
  htfMode: 'reject',
  minRiskReward: 2.0,
  maxRiskReward: 3.0,
  requireMss: true,
  requireZoneConfluence: true,
  usePocFlipBias: true
};

/** v2 behaviour, for backtest comparison only. */
export const V2_OPTIONS: StrategyOptions = {
  htfMode: 'reject',
  minRiskReward: 2.0,
  maxRiskReward: Infinity,
  requireMss: false,
  requireZoneConfluence: false,
  usePocFlipBias: false
};

export interface StrategyInput {
  symbol: string;
  structureCandles: Candle[]; // 4H, closed candles only
  entryCandles: Candle[]; // 15m, closed candles only
  alreadySweptOpenTimesMs?: Set<number>;
  nowMs: number;
  options?: StrategyOptions;
}

/**
 * Liquidity-sweep reversal, v3 (Robin Sir transcript rules, liquidity kept):
 *  1. 4H swing highs/lows ("resting liquidity"), engineered = respected 2+ times.
 *  2. 15m sweep (wick through, close back inside) + pin-bar/engulfing reaction
 *     AND MSS/CHOCH confirmation (close through the minor swing) — pin bar
 *     alone was too weak (2026-12-15 backtest: 12.9% win, -13.33R).
 *  3. Zone confluence: swept level near previous-day/session POC, a
 *     low-volume node, or day/prev-day high/low. No reference level, no trade.
 *  4. POC-flip bias: price holding above prev-day POC = support (UP bias).
 *  5. Target: nearest opposite engineered swing clearing 2R, capped at 3R
 *     (the old 12R targets almost never filled).
 *  6. Freshness + ATR stop buffer + HTF bias as in v2.
 * NOT copied from the transcripts: news trading, doubling risk after a
 * loss, confirmation-free entries, large lots. User caps stay.
 */
export function runLiquidityStrategy(input: StrategyInput): LiquiditySignal | null {
  const { symbol, structureCandles, entryCandles, nowMs } = input;
  const opts = input.options ?? {};
  const maxAge = opts.maxReactionAgeCandles ?? 2;
  const maxDriftR = opts.maxEntryDriftR ?? 0.3;
  const htfMode = opts.htfMode ?? 'label';
  const minRR = opts.minRiskReward ?? 2.0;
  const maxRR = opts.maxRiskReward ?? 3.0;
  const requireMss = opts.requireMss ?? true;
  const swept = input.alreadySweptOpenTimesMs ?? new Set<number>();
  if (entryCandles.length === 0) return null;

  const swings = detectSwingPoints(structureCandles, 3);
  const candidates = unsweptSwings(swings, swept);
  const bias: HtfBias = htfMode === 'off' ? 'NEUTRAL' : htfBias(structureCandles);
  const atr = averageTrueRange(entryCandles, 14);
  const buffer = stopBuffer(symbol, atr, opts.stopBufferAtrMultiple ?? 0.15);
  const minStop = minStopDistance(symbol);
  const lastClose = entryCandles[entryCandles.length - 1].close;

  // v3 zone levels from entry candles (prev day + today, UTC days).
  const prevDay = dayCandles(entryCandles, nowMs, -1);
  const today = dayCandles(entryCandles, nowMs, 0);
  const prevProfile = computeVolumeProfile(prevDay);
  const sessionProfile = computeVolumeProfile(today);
  const zones = dayZones(entryCandles, nowMs);
  const zoneTol = Math.max(atr * 0.5, minStop);
  const flipBias = opts.usePocFlipBias ? pocFlipBias(entryCandles, nowMs, zoneTol) : 'NEUTRAL';

  const confluenceFor = (level: number): string[] => {
    const hits: string[] = [];
    const near = (p: number | null | undefined) => p != null && Math.abs(level - p) <= zoneTol;
    if (near(prevProfile?.poc)) hits.push('prevDayPOC');
    if (near(sessionProfile?.poc)) hits.push('sessionPOC');
    if ((prevProfile?.lowVolumeNodes ?? []).some(near)) hits.push('LVN');
    if (near(zones.prevDayHigh)) hits.push('prevDayHigh');
    if (near(zones.prevDayLow)) hits.push('prevDayLow');
    if (near(zones.todayHigh)) hits.push('dayHigh');
    if (near(zones.todayLow)) hits.push('dayLow');
    return hits;
  };

  for (const swing of candidates) {
    // Only look for sweeps in the recent window: a sweep older than the
    // reaction window + freshness allowance can never produce a fresh signal.
    const searchFrom = Math.max(0, entryCandles.length - (maxAge + 9));
    const sweepEvent = findSweep(entryCandles, swing, Number.isFinite(searchFrom) ? searchFrom : 0);
    if (!sweepEvent) continue;

    const direction = swing.kind === 'HIGH' ? 'DOWN' : 'UP';
    const counter = isCounterTrend(direction, bias);
    if (counter && htfMode === 'reject') continue;
    if (flipBias !== 'NEUTRAL' && direction !== flipBias) continue;

    const confluence = confluenceFor(swing.price);
    if (opts.requireZoneConfluence && confluence.length === 0) continue;

    const reactionIdx = findReaction(entryCandles, sweepEvent.sweepCandleIndex, direction, 3);
    if (reactionIdx === null) continue;

    // v3: MSS/CHOCH confirmation; entry is at the later of reaction/MSS close.
    let entryIdx = reactionIdx;
    let mssConfirmed = false;
    if (requireMss) {
      const mssIdx = findMssConfirmation(entryCandles, sweepEvent.sweepCandleIndex, direction, 6);
      if (mssIdx === null) continue;
      mssConfirmed = true;
      entryIdx = Math.max(reactionIdx, mssIdx);
    }

    // Freshness: entry candle must be within the last `maxAge` closed candles.
    if (entryCandles.length - 1 - entryIdx > maxAge) continue;

    const entryPrice = entryCandles[entryIdx].close;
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
    const target = selectTargetByMinRR(targets, entryPrice, riskDistance, minRR);
    if (!target) continue;

    // Cap the target at maxRR: distant liquidity is the direction, not the TP.
    let takeProfit = target.price;
    if (Number.isFinite(maxRR)) {
      const cap = direction === 'UP' ? entryPrice + maxRR * riskDistance : entryPrice - maxRR * riskDistance;
      takeProfit = direction === 'UP' ? Math.min(takeProfit, cap) : Math.max(takeProfit, cap);
    }

    return {
      type: 'ENTRY_READY',
      symbol,
      direction,
      entryPrice,
      stopLoss,
      takeProfit,
      targetSwing: target,
      sweptSwing: swing,
      sweepCandleIndex: sweepEvent.sweepCandleIndex,
      reactionCandleIndex: entryIdx,
      createdAtMs: nowMs,
      htfBias: bias,
      counterTrend: counter,
      atr,
      stopBufferUsed: buffer,
      poc: prevProfile?.poc,
      zoneConfluence: confluence,
      mssConfirmed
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

export function selectTargetByMinRR(
  targets: SwingPoint[],
  entryPrice: number,
  riskDistance: number,
  minRiskReward = 1.5
): SwingPoint | undefined {
  if (riskDistance <= 0) return undefined;
  return targets.find((t) => Math.abs(t.price - entryPrice) / riskDistance >= minRiskReward);
}
