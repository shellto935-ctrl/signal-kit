import type { Candle } from './types.js';
import { runLiquidityStrategy, type StrategyOptions } from './strategy.js';
import { activeSession, DEFAULT_SESSION_WINDOWS, type SessionWindow } from './filters.js';
import { canSignal, freshDiscipline, recordOutcome, recordSignalSent } from './risk.js';

export interface BacktestTrade {
  symbol: string;
  direction: 'UP' | 'DOWN';
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  entryTimeMs: number;
  session: string;
  outcome: 'WIN' | 'LOSS' | 'OPEN';
  /** net R after spread/commission cost */
  rMultiple: number;
  /** research telemetry (2026-12-21): gross R before costs, cost in R */
  grossR?: number;
  costR?: number;
  /** max adverse / favourable excursion in R over the holding window
   *  (candle extremes; intrabar order unknown, so a same-candle TP+SL
   *  trade can show maeR <= -1 and mfeR >= target R) */
  maeR?: number;
  mfeR?: number;
  exitTimeMs?: number;
  holdCandles?: number;
}

export interface BacktestSummary {
  trades: number;
  wins: number;
  losses: number;
  open: number;
  winRatePct: number;
  avgR: number;
  totalR: number;
  maxDrawdownR: number;
  bySymbol: Record<string, { trades: number; wins: number; totalR: number }>;
  bySession: Record<string, { trades: number; wins: number; totalR: number }>;
}

export interface BacktestInput {
  symbol: string;
  structureCandles: Candle[]; // 4H
  entryCandles: Candle[]; // 15m
  /** round-trip cost in price units (spread + commission equivalent), e.g. EUR/USD 0.00012, XAU/USD 0.35 */
  costPriceUnits?: number;
  sessionWindows?: SessionWindow[];
  sessionFilter?: boolean;
  discipline?: boolean;
  strategyOptions?: StrategyOptions;
  /** max candles to wait for TP/SL before marking OPEN (default 96 = 24h) */
  maxHoldCandles?: number;
}

const H4_MS = 4 * 3600 * 1000;
const M15_MS = 15 * 60 * 1000;

/**
 * Walk-forward backtest, no look-ahead:
 * at each 15m candle close, the strategy sees only 4H candles that had
 * already closed by then and 15m candles up to now. Outcome is resolved on
 * later candles; if TP and SL are touched in the same candle it counts as
 * LOSS (conservative). Costs are deducted in R terms.
 */
export function runWalkForwardBacktest(input: BacktestInput): { trades: BacktestTrade[]; summary: BacktestSummary } {
  const { symbol, structureCandles, entryCandles } = input;
  const cost = input.costPriceUnits ?? defaultCost(symbol);
  const windows = input.sessionWindows ?? DEFAULT_SESSION_WINDOWS;
  const maxHold = input.maxHoldCandles ?? 96;
  const trades: BacktestTrade[] = [];
  const swept = new Set<number>();
  let discipline = freshDiscipline(entryCandles[0]?.openTimeMs ?? 0);
  let openUntilIdx = -1;

  for (let i = 30; i < entryCandles.length; i++) {
    if (i <= openUntilIdx) continue; // one position at a time
    const nowMs = entryCandles[i].openTimeMs + M15_MS;
    const session = activeSession(nowMs, windows);
    if (input.sessionFilter !== false && !session) continue;
    if (input.discipline !== false && !canSignal(discipline, nowMs).allowed) continue;

    const closedStructure = structureCandles.filter((c) => c.openTimeMs + H4_MS <= nowMs);
    if (closedStructure.length < 10) continue;
    const entrySlice = entryCandles.slice(Math.max(0, i - 319), i + 1); // ~3.3 days: prev-day POC/day zones

    const signal = runLiquidityStrategy({
      symbol,
      structureCandles: closedStructure,
      entryCandles: entrySlice,
      alreadySweptOpenTimesMs: swept,
      nowMs,
      options: input.strategyOptions
    });
    if (!signal) continue;
    swept.add(signal.sweptSwing.openTimeMs);
    discipline = recordSignalSent(discipline, nowMs);

    const risk = Math.abs(signal.entryPrice - signal.stopLoss);
    const rr = risk > 0 ? Math.abs(signal.takeProfit - signal.entryPrice) / risk : 0;
    const costR = risk > 0 ? cost / risk : 0;
    let outcome: BacktestTrade['outcome'] = 'OPEN';
    let exitIdx = Math.min(entryCandles.length - 1, i + maxHold);
    let maeR = 0;
    let mfeR = 0;
    for (let j = i + 1; j <= Math.min(entryCandles.length - 1, i + maxHold); j++) {
      const c = entryCandles[j];
      if (risk > 0) {
        const adverse = signal.direction === 'UP'
          ? (c.low - signal.entryPrice) / risk
          : (signal.entryPrice - c.high) / risk;
        const favourable = signal.direction === 'UP'
          ? (c.high - signal.entryPrice) / risk
          : (signal.entryPrice - c.low) / risk;
        maeR = Math.min(maeR, adverse);
        mfeR = Math.max(mfeR, favourable);
      }
      const hitTp = signal.direction === 'UP' ? c.high >= signal.takeProfit : c.low <= signal.takeProfit;
      const hitSl = signal.direction === 'UP' ? c.low <= signal.stopLoss : c.high >= signal.stopLoss;
      if (hitSl) { outcome = 'LOSS'; exitIdx = j; break; }
      if (hitTp) { outcome = 'WIN'; exitIdx = j; break; }
    }
    openUntilIdx = exitIdx;
    const grossR = outcome === 'WIN' ? rr : outcome === 'LOSS' ? -1 : 0;
    const rMultiple = outcome === 'OPEN' ? 0 : grossR - costR;
    if (outcome !== 'OPEN') discipline = recordOutcome(discipline, outcome, entryCandles[exitIdx].openTimeMs);
    trades.push({
      symbol,
      direction: signal.direction,
      entryPrice: signal.entryPrice,
      stopLoss: signal.stopLoss,
      takeProfit: signal.takeProfit,
      entryTimeMs: nowMs,
      session: session ?? 'OffSession',
      outcome,
      rMultiple: Number(rMultiple.toFixed(3)),
      grossR: Number(grossR.toFixed(3)),
      costR: Number(costR.toFixed(3)),
      maeR: Number(maeR.toFixed(3)),
      mfeR: Number(mfeR.toFixed(3)),
      exitTimeMs: entryCandles[exitIdx].openTimeMs + M15_MS,
      holdCandles: exitIdx - i
    });
  }
  return { trades, summary: summarize(trades) };
}

export function defaultCost(symbol: string): number {
  const s = symbol.toUpperCase();
  if (s.includes('XAU')) return 0.35; // ~$0.30 spread + commission equivalent
  if (s.includes('GBP')) return 0.00018;
  return 0.00012;
}

export function summarize(trades: BacktestTrade[]): BacktestSummary {
  const wins = trades.filter((t) => t.outcome === 'WIN').length;
  const losses = trades.filter((t) => t.outcome === 'LOSS').length;
  const open = trades.filter((t) => t.outcome === 'OPEN').length;
  const closed = wins + losses;
  const totalR = trades.reduce((s, t) => s + t.rMultiple, 0);
  let equity = 0;
  let peak = 0;
  let maxDd = 0;
  for (const t of trades) {
    equity += t.rMultiple;
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, peak - equity);
  }
  const group = (key: (t: BacktestTrade) => string) => {
    const out: Record<string, { trades: number; wins: number; totalR: number }> = {};
    for (const t of trades) {
      const k = key(t);
      out[k] ??= { trades: 0, wins: 0, totalR: 0 };
      out[k].trades++;
      if (t.outcome === 'WIN') out[k].wins++;
      out[k].totalR = Number((out[k].totalR + t.rMultiple).toFixed(3));
    }
    return out;
  };
  return {
    trades: trades.length,
    wins,
    losses,
    open,
    winRatePct: closed ? Number(((wins / closed) * 100).toFixed(1)) : 0,
    avgR: closed ? Number((totalR / closed).toFixed(3)) : 0,
    totalR: Number(totalR.toFixed(3)),
    maxDrawdownR: Number(maxDd.toFixed(3)),
    bySymbol: group((t) => t.symbol),
    bySession: group((t) => t.session)
  };
}

export function formatBacktestSummary(symbol: string, s: BacktestSummary): string {
  return [
    `${symbol}: trades=${s.trades} wins=${s.wins} losses=${s.losses} open=${s.open} ` +
      `winRate=${s.winRatePct}% avgR=${s.avgR} totalR=${s.totalR} maxDrawdown=${s.maxDrawdownR}R`,
    `  bySession: ${JSON.stringify(s.bySession)}`
  ].join('\n');
}
