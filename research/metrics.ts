import type { BacktestTrade } from '../src/backtest-engine.js';

/** Shared performance metrics for research reports. R-based, net of costs
 *  (rMultiple already deducts spread/commission/slippage cost). */
export interface TradeMetrics {
  trades: number;
  wins: number;
  losses: number;
  open: number;
  winRatePct: number;
  /** gross winning R / gross losing R (net rMultiple); null when no losses */
  profitFactor: number | null;
  /** mean net R per closed trade */
  expectancyR: number;
  totalR: number;
  grossTotalR: number;
  totalCostR: number;
  maxDrawdownR: number;
  maxConsecutiveLosses: number;
}

const r3 = (n: number) => Number(n.toFixed(3));

export function tradeMetrics(trades: BacktestTrade[]): TradeMetrics {
  const closed = trades.filter((t) => t.outcome !== 'OPEN');
  const wins = closed.filter((t) => t.outcome === 'WIN');
  const losses = closed.filter((t) => t.outcome === 'LOSS');
  const grossWin = wins.reduce((s, t) => s + Math.max(0, t.rMultiple), 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + Math.min(0, t.rMultiple), 0));
  const totalR = closed.reduce((s, t) => s + t.rMultiple, 0);
  let equity = 0, peak = 0, maxDd = 0, streak = 0, maxStreak = 0;
  for (const t of [...closed].sort((a, b) => a.entryTimeMs - b.entryTimeMs)) {
    equity += t.rMultiple;
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, peak - equity);
    streak = t.outcome === 'LOSS' ? streak + 1 : 0;
    maxStreak = Math.max(maxStreak, streak);
  }
  return {
    trades: trades.length,
    wins: wins.length,
    losses: losses.length,
    open: trades.length - closed.length,
    winRatePct: closed.length ? Number(((wins.length / closed.length) * 100).toFixed(1)) : 0,
    profitFactor: grossLoss > 0 ? r3(grossWin / grossLoss) : null,
    expectancyR: closed.length ? r3(totalR / closed.length) : 0,
    totalR: r3(totalR),
    grossTotalR: r3(closed.reduce((s, t) => s + (t.grossR ?? t.rMultiple), 0)),
    totalCostR: r3(closed.reduce((s, t) => s + (t.costR ?? 0), 0)),
    maxDrawdownR: r3(maxDd),
    maxConsecutiveLosses: maxStreak
  };
}

export function groupMetrics<T extends BacktestTrade>(
  trades: T[],
  key: (t: T) => string
): Record<string, TradeMetrics> {
  const groups = new Map<string, T[]>();
  for (const t of trades) {
    const k = key(t);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(t);
  }
  return Object.fromEntries([...groups.entries()].sort().map(([k, v]) => [k, tradeMetrics(v)]));
}
