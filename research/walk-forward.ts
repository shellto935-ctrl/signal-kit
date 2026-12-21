import type { Candle } from '../src/types.js';
import {
  runWalkForwardBacktest, defaultCost,
  type BacktestTrade
} from '../src/backtest-engine.js';
import type { StrategyOptions } from '../src/strategy.js';
import { tradeMetrics, type TradeMetrics } from './metrics.js';
import { tagTrades, regimeBreakdown, type TaggedTrade, type RegimeBreakdown } from './regime.js';

/**
 * Rolling walk-forward evaluation.
 *
 * The strategy has no parameters tuned here: each "train" window is only
 * warm-up history (structure swings, POC, ATR) so the test window starts
 * with the same context live trading would have. Only trades whose ENTRY
 * falls inside the test window are counted, and test windows never overlap
 * the data used to choose anything — there is no fitting step to leak.
 * If parameters are ever tuned in future, tuning must use train windows
 * only and this harness already separates them.
 *
 * Costs: round-trip spread+commission (defaultCost) PLUS a slippage
 * allowance, both in price units, deducted in R by the engine.
 */

export interface WalkForwardConfig {
  trainDays: number;
  testDays: number;
  stepDays: number;
  /** extra slippage allowance in price units; default 25% of spread cost */
  slippagePriceUnits?: number;
  /** override total round-trip cost (spread+commission+slippage) */
  costPriceUnits?: number;
  strategyOptions?: StrategyOptions;
}

export interface WalkForwardWindow {
  index: number;
  trainStartMs: number;
  testStartMs: number;
  testEndMs: number;
  metrics: TradeMetrics;
  trades: TaggedTrade[];
}

export interface WalkForwardResult {
  symbol: string;
  config: Required<Omit<WalkForwardConfig, 'strategyOptions'>> & { strategyOptions?: StrategyOptions };
  dataRange: { entryCandles: number; structureCandles: number; fromMs: number; toMs: number };
  windows: WalkForwardWindow[];
  /** all test-window trades combined (windows may overlap if step < test) */
  combined: TradeMetrics;
  combinedTrades: TaggedTrade[];
  profitableWindows: number;
  regime: RegimeBreakdown;
}

const DAY = 24 * 3600 * 1000;

export function walkForwardWindows(
  fromMs: number, toMs: number, trainDays: number, testDays: number, stepDays: number
): { trainStartMs: number; testStartMs: number; testEndMs: number }[] {
  const out = [];
  for (let testStart = fromMs + trainDays * DAY; testStart + testDays * DAY <= toMs + DAY; testStart += stepDays * DAY) {
    out.push({
      trainStartMs: testStart - trainDays * DAY,
      testStartMs: testStart,
      testEndMs: Math.min(testStart + testDays * DAY, toMs + DAY)
    });
    if (stepDays <= 0) break;
  }
  return out;
}

export function runWalkForward(
  symbol: string,
  structureCandles: Candle[],
  entryCandles: Candle[],
  config: WalkForwardConfig
): WalkForwardResult {
  const spreadCost = defaultCost(symbol);
  const slippage = config.slippagePriceUnits ?? spreadCost * 0.25;
  const cost = config.costPriceUnits ?? spreadCost + slippage;
  const fromMs = entryCandles[0]?.openTimeMs ?? 0;
  const toMs = entryCandles[entryCandles.length - 1]?.openTimeMs ?? 0;

  const windows: WalkForwardWindow[] = [];
  const spans = walkForwardWindows(fromMs, toMs, config.trainDays, config.testDays, config.stepDays);
  spans.forEach((span, index) => {
    // Engine sees train+test candles; discipline/swept state starts fresh at
    // train start, exactly like a cold start before the test period.
    // One extra day past test end is included ONLY so trades entered inside
    // the test window can resolve TP/SL (maxHold = 96 candles = 24h);
    // entries at/after testEndMs are filtered out below, never counted.
    const entrySlice = entryCandles.filter(
      (c) => c.openTimeMs >= span.trainStartMs && c.openTimeMs < span.testEndMs + DAY
    );
    const { trades } = runWalkForwardBacktest({
      symbol,
      structureCandles,
      entryCandles: entrySlice,
      costPriceUnits: cost,
      strategyOptions: config.strategyOptions
    });
    const testTrades = trades.filter(
      (t) => t.entryTimeMs >= span.testStartMs && t.entryTimeMs < span.testEndMs
    );
    const tagged = tagTrades(testTrades, entryCandles);
    windows.push({ index, ...span, metrics: tradeMetrics(tagged), trades: tagged });
  });

  const combinedTrades = windows.flatMap((w) => w.trades)
    .sort((a, b) => a.entryTimeMs - b.entryTimeMs);
  return {
    symbol,
    config: {
      trainDays: config.trainDays,
      testDays: config.testDays,
      stepDays: config.stepDays,
      slippagePriceUnits: slippage,
      costPriceUnits: cost,
      strategyOptions: config.strategyOptions
    },
    dataRange: {
      entryCandles: entryCandles.length,
      structureCandles: structureCandles.length,
      fromMs, toMs
    },
    windows,
    combined: tradeMetrics(combinedTrades),
    combinedTrades,
    profitableWindows: windows.filter((w) => w.metrics.totalR > 0).length,
    regime: regimeBreakdown(combinedTrades)
  };
}

export function formatWalkForward(r: WalkForwardResult): string {
  const d = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const lines = [
    `${r.symbol} walk-forward train=${r.config.trainDays}d test=${r.config.testDays}d step=${r.config.stepDays}d ` +
    `cost=${r.config.costPriceUnits} (incl slippage ${r.config.slippagePriceUnits}) ` +
    `data ${d(r.dataRange.fromMs)}..${d(r.dataRange.toMs)} (${r.dataRange.entryCandles} 15m candles)`
  ];
  for (const w of r.windows) {
    const m = w.metrics;
    lines.push(
      `  window ${w.index + 1} test ${d(w.testStartMs)}..${d(w.testEndMs)} trades=${m.trades} ` +
      `winRate=${m.winRatePct}% PF=${m.profitFactor ?? 'n/a'} expectancy=${m.expectancyR}R ` +
      `total=${m.totalR}R maxDD=${m.maxDrawdownR}R`
    );
  }
  const c = r.combined;
  lines.push(
    `  COMBINED trades=${c.trades} wins=${c.wins} losses=${c.losses} open=${c.open} winRate=${c.winRatePct}% ` +
    `PF=${c.profitFactor ?? 'n/a'} expectancy=${c.expectancyR}R total=${c.totalR}R (gross ${c.grossTotalR}R, costs ${c.totalCostR}R) ` +
    `maxDD=${c.maxDrawdownR}R profitableWindows=${r.profitableWindows}/${r.windows.length}`
  );
  for (const [k, m] of Object.entries(r.regime.byRegime)) {
    lines.push(`  regime ${k}: trades=${m.trades} expectancy=${m.expectancyR}R total=${m.totalR}R PF=${m.profitFactor ?? 'n/a'}`);
  }
  return lines.join('\n');
}

export type { BacktestTrade };
