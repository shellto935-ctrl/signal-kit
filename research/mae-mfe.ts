import type { BacktestTrade } from '../src/backtest-engine.js';

/**
 * MAE/MFE analysis. MAE = worst excursion against the trade (R, <= 0),
 * MFE = best excursion in favour (R, >= 0), recorded by the backtest
 * engine from candle extremes over the holding window.
 * Reads: losses that first reached +1R+ suggest exit/partial-profit room;
 * wins that first went deep negative suggest stop placement is fragile;
 * MFE far beyond target suggests targets could be wider (test, don't assume).
 */
export interface MaeMfeSummary {
  trades: number;
  avgMaeR: number;
  avgMfeR: number;
  medianMaeR: number;
  medianMfeR: number;
  /** losses that were at some point >= +1R in profit */
  lossesThatReached1R: number;
  lossesThatReached1RPct: number;
  /** wins that first went <= -0.8R against */
  winsNearlyStopped: number;
  /** share of MFE actually captured by closed trades (rMultiple / mfeR) */
  avgMfeCapturePct: number | null;
  byOutcome: Record<string, { trades: number; avgMaeR: number; avgMfeR: number }>;
}

const r3 = (n: number) => Number(n.toFixed(3));
const avg = (xs: number[]) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : 0);
const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

export function maeMfeSummary(trades: BacktestTrade[]): MaeMfeSummary {
  const withExcursion = trades.filter((t) => t.maeR !== undefined && t.mfeR !== undefined);
  const losses = withExcursion.filter((t) => t.outcome === 'LOSS');
  const wins = withExcursion.filter((t) => t.outcome === 'WIN');
  const reached = losses.filter((t) => (t.mfeR ?? 0) >= 1).length;
  const captures = withExcursion
    .filter((t) => t.rMultiple > 0 && (t.mfeR ?? 0) > 0.1)
    .map((t) => (t.rMultiple / (t.mfeR as number)) * 100);
  const group = (ts: BacktestTrade[]) => ({
    trades: ts.length,
    avgMaeR: r3(avg(ts.map((t) => t.maeR ?? 0))),
    avgMfeR: r3(avg(ts.map((t) => t.mfeR ?? 0)))
  });
  return {
    trades: withExcursion.length,
    avgMaeR: r3(avg(withExcursion.map((t) => t.maeR ?? 0))),
    avgMfeR: r3(avg(withExcursion.map((t) => t.mfeR ?? 0))),
    medianMaeR: r3(median(withExcursion.map((t) => t.maeR ?? 0))),
    medianMfeR: r3(median(withExcursion.map((t) => t.mfeR ?? 0))),
    lossesThatReached1R: reached,
    lossesThatReached1RPct: losses.length ? Number(((reached / losses.length) * 100).toFixed(1)) : 0,
    winsNearlyStopped: wins.filter((t) => (t.maeR ?? 0) <= -0.8).length,
    avgMfeCapturePct: captures.length ? Number(avg(captures).toFixed(1)) : null,
    byOutcome: { WIN: group(wins), LOSS: group(losses), OPEN: group(withExcursion.filter((t) => t.outcome === 'OPEN')) }
  };
}
