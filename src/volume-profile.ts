import type { Candle } from './types.js';

/**
 * Volume profile / POC (Robin Sir transcripts 01–04): the price where the
 * most volume traded (Point of Control) acts as support/resistance, and
 * breaks of it flip its role. Low-volume nodes (LVN) are prices price
 * passed through quickly — they also act as support/resistance.
 *
 * Weighting: real candle volume when available (MT5 tick volume, gold
 * futures). Yahoo FX spot volume is all zeros, so we fall back to
 * time-at-price (TPO): each candle contributes weight 1 spread over the
 * bins its range covers. TPO POC ≈ where price spent the most time —
 * an approximation, labelled as such in reports.
 */
export interface VolumeProfile {
  poc: number;
  /** low-volume node prices (local minima well below POC volume) */
  lowVolumeNodes: number[];
  valueAreaHigh: number;
  valueAreaLow: number;
  /** true when real volume was used, false for TPO fallback */
  usedRealVolume: boolean;
}

export function computeVolumeProfile(candles: Candle[], bins = 24): VolumeProfile | null {
  if (candles.length < 8) return null;
  const lo = Math.min(...candles.map((c) => c.low));
  const hi = Math.max(...candles.map((c) => c.high));
  if (!(hi > lo)) return null;
  const width = (hi - lo) / bins;
  const profile = new Array<number>(bins).fill(0);
  const totalVolume = candles.reduce((s, c) => s + (c.volume ?? 0), 0);
  const usedRealVolume = totalVolume > 0;

  for (const c of candles) {
    const weight = usedRealVolume ? (c.volume ?? 0) : 1;
    if (weight <= 0) continue;
    const from = Math.max(0, Math.floor((c.low - lo) / width));
    const to = Math.min(bins - 1, Math.floor((c.high - lo) / width));
    const span = to - from + 1;
    for (let b = from; b <= to; b++) profile[b] += weight / span;
  }

  let pocBin = 0;
  for (let b = 1; b < bins; b++) if (profile[b] > profile[pocBin]) pocBin = b;
  const center = (b: number) => lo + (b + 0.5) * width;

  // Value area: expand from POC until 70% of total weight is covered.
  const total = profile.reduce((s, v) => s + v, 0);
  let covered = profile[pocBin];
  let vaLo = pocBin;
  let vaHi = pocBin;
  while (covered < total * 0.7 && (vaLo > 0 || vaHi < bins - 1)) {
    const nextLo = vaLo > 0 ? profile[vaLo - 1] : -1;
    const nextHi = vaHi < bins - 1 ? profile[vaHi + 1] : -1;
    if (nextHi >= nextLo) { vaHi++; covered += profile[vaHi]; }
    else { vaLo--; covered += profile[vaLo]; }
  }

  // LVNs: interior bins that are local minima with < 35% of POC weight.
  const lowVolumeNodes: number[] = [];
  for (let b = 1; b < bins - 1; b++) {
    if (profile[b] < profile[pocBin] * 0.35 && profile[b] <= profile[b - 1] && profile[b] <= profile[b + 1]) {
      lowVolumeNodes.push(center(b));
    }
  }

  return {
    poc: center(pocBin),
    lowVolumeNodes,
    valueAreaHigh: lo + (vaHi + 1) * width,
    valueAreaLow: lo + vaLo * width,
    usedRealVolume
  };
}

const DAY_MS = 24 * 3600 * 1000;

/** Candles belonging to the UTC day containing nowMs (closed candles only, caller filters). */
export function dayCandles(candles: Candle[], nowMs: number, dayOffset = 0): Candle[] {
  const start = Math.floor(nowMs / DAY_MS) * DAY_MS + dayOffset * DAY_MS;
  return candles.filter((c) => c.openTimeMs >= start && c.openTimeMs < start + DAY_MS);
}

export interface DayZones {
  todayHigh: number | null;
  todayLow: number | null;
  prevDayHigh: number | null;
  prevDayLow: number | null;
}

/** Day high = resistance, day low = support; previous day's too (transcripts 01/02/04). */
export function dayZones(candles: Candle[], nowMs: number): DayZones {
  const today = dayCandles(candles, nowMs, 0);
  const prev = dayCandles(candles, nowMs, -1);
  const hl = (cs: Candle[]) =>
    cs.length ? { high: Math.max(...cs.map((c) => c.high)), low: Math.min(...cs.map((c) => c.low)) } : null;
  const t = hl(today);
  const p = hl(prev);
  return {
    todayHigh: t?.high ?? null,
    todayLow: t?.low ?? null,
    prevDayHigh: p?.high ?? null,
    prevDayLow: p?.low ?? null
  };
}

/**
 * POC flip bias (transcript 04): if the last closed price is above the
 * previous day's POC and holding, POC now acts as support -> UP bias;
 * below it, resistance -> DOWN bias. NEUTRAL when price is on the POC.
 */
export function pocFlipBias(candles: Candle[], nowMs: number, tolerance: number): 'UP' | 'DOWN' | 'NEUTRAL' {
  const prev = dayCandles(candles, nowMs, -1);
  const profile = computeVolumeProfile(prev);
  if (!profile || candles.length === 0) return 'NEUTRAL';
  const lastClose = candles[candles.length - 1].close;
  if (lastClose > profile.poc + tolerance) return 'UP';
  if (lastClose < profile.poc - tolerance) return 'DOWN';
  return 'NEUTRAL';
}
