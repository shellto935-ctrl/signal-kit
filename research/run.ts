import type { Candle } from '../src/types.js';
import { V3_OPTIONS } from '../src/strategy.js';
import { runWalkForward, formatWalkForward } from './walk-forward.js';
import { lookaheadTest, indicatorStability } from './validation.js';
import { maeMfeSummary } from './mae-mfe.js';
import { saveExperiment } from './experiment.js';

/**
 * Research engine runner (2026-12-21). Observation only: strategy, entry
 * and risk rules are NOT changed. Data: Yahoo Finance public chart API,
 * same source/method as scripts/backtest-v3.mjs (15m 60d, 1h 6mo -> 4H).
 * XAU/USD is GC=F gold futures proxy, not spot — labelled as such.
 *
 * Usage: npm run research   (builds research/ then runs)
 */
const SYMBOLS = [
  { label: 'EUR/USD', yahoo: 'EURUSD=X' },
  { label: 'GBP/USD', yahoo: 'GBPUSD=X' },
  { label: 'XAU/USD', yahoo: 'GC=F' }
];

async function candles(yahoo: string, interval: string, range: string): Promise<Candle[]> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahoo)}?interval=${interval}&range=${range}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) throw new Error(`yahoo ${res.status} ${yahoo}`);
  const d = (await res.json()) as any;
  const r = d?.chart?.result?.[0];
  const q = r.indicators.quote[0];
  const out: Candle[] = [];
  for (let i = 0; i < r.timestamp.length; i++) {
    if ([q.open[i], q.high[i], q.low[i], q.close[i]].some((v) => v == null)) continue;
    out.push({
      openTimeMs: r.timestamp[i] * 1000,
      open: q.open[i], high: q.high[i], low: q.low[i], close: q.close[i],
      volume: q.volume?.[i] ?? 0
    });
  }
  return out;
}

function aggregate4h(hourly: Candle[]): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i + 3 < hourly.length; i += 4) {
    const g = hourly.slice(i, i + 4);
    out.push({
      openTimeMs: g[0].openTimeMs,
      open: g[0].open,
      high: Math.max(...g.map((c) => c.high)),
      low: Math.min(...g.map((c) => c.low)),
      close: g[3].close,
      volume: g.reduce((a, c) => a + (c.volume ?? 0), 0)
    });
  }
  return out;
}

const config = {
  strategyOptions: 'V3_OPTIONS (MSS+cap3R+zone confluence+POC flip, HTF reject)',
  walkForward: { trainDays: 21, testDays: 7, stepDays: 7 },
  costs: 'defaultCost spread+commission + 25% slippage allowance, deducted in R',
  lookahead: { truncateFraction: 0.6, guardCandles: 96 },
  stabilityHistoryLengths: [100, 320, 1000, 3000]
};

const results: Record<string, unknown> = {};

for (const s of SYMBOLS) {
  const entry = await candles(s.yahoo, '15m', '60d');
  const structure = aggregate4h(await candles(s.yahoo, '60m', '6mo'));
  console.log(
    `\n${s.label}: 15m ${entry.length} candles ` +
    `${new Date(entry[0].openTimeMs).toISOString()} .. ${new Date(entry[entry.length - 1].openTimeMs).toISOString()}, 4H ${structure.length}`
  );

  const wf = runWalkForward(s.label, structure, entry, {
    ...config.walkForward,
    strategyOptions: V3_OPTIONS
  });
  console.log(formatWalkForward(wf));

  const maeMfe = maeMfeSummary(wf.combinedTrades);
  console.log(
    `  MAE/MFE trades=${maeMfe.trades} avgMAE=${maeMfe.avgMaeR}R avgMFE=${maeMfe.avgMfeR}R ` +
    `lossesThatReached+1R=${maeMfe.lossesThatReached1R} (${maeMfe.lossesThatReached1RPct}%) ` +
    `winsNearlyStopped=${maeMfe.winsNearlyStopped} mfeCapture=${maeMfe.avgMfeCapturePct ?? 'n/a'}%`
  );

  const lookahead = lookaheadTest(s.label, structure, entry, {
    ...config.lookahead,
    strategyOptions: V3_OPTIONS
  });
  console.log(
    `  LOOKAHEAD truncate@${new Date(lookahead.truncateAtMs).toISOString()} ` +
    `compared=${lookahead.comparedTrades} mismatches=${lookahead.mismatches.length} ` +
    `${lookahead.passed ? 'PASS' : 'FAIL ' + JSON.stringify(lookahead.mismatches)}`
  );

  const stability = indicatorStability(s.label, structure, entry, config.stabilityHistoryLengths);
  console.log(
    `  STABILITY maxDriftPct=${JSON.stringify(stability.maxDriftPct)} biasStable=${stability.biasStable} ` +
    `rows=${stability.rows.map((r) => `${r.historyCandles}c:atr=${r.atr},adx=${r.adx},bias=${r.htfBias},poc=${r.prevDayPoc}`).join(' | ')}`
  );

  results[s.label] = { walkForward: wf, maeMfe, lookahead, stability };
}

const path = await saveExperiment(
  'walk-forward-lookahead-stability-maemfe-regime',
  config,
  'Yahoo Finance chart API: EURUSD=X, GBPUSD=X, GC=F (gold futures proxy); 15m 60d, 1h 6mo aggregated to 4H',
  results
);
console.log(`\nExperiment saved: ${path}`);
console.log('Honest note: small sample, proxy gold data, demo research only. Negative expectancy = no proven edge.');
