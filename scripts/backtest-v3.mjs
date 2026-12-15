// Backtest v2 vs v3 on identical Yahoo data/method as 2026-12-15 report.
// Variants isolate each Robin Sir rule. No look-ahead (engine slices data).
import { runWalkForwardBacktest, summarize } from '../dist/backtest-engine.js';
import { V2_OPTIONS, V3_OPTIONS } from '../dist/strategy.js';

const SYMBOLS = [
  { label: 'EUR/USD', yahoo: 'EURUSD=X' },
  { label: 'GBP/USD', yahoo: 'GBPUSD=X' },
  { label: 'XAU/USD', yahoo: 'GC=F' },
];

async function candles(yahoo, interval, range) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahoo)}?interval=${interval}&range=${range}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`yahoo ${res.status} ${yahoo}`);
  const d = await res.json();
  const r = d?.chart?.result?.[0];
  const q = r.indicators.quote[0];
  const out = [];
  for (let i = 0; i < r.timestamp.length; i++) {
    if ([q.open[i], q.high[i], q.low[i], q.close[i]].some((v) => v == null)) continue;
    out.push({ openTimeMs: r.timestamp[i] * 1000, open: q.open[i], high: q.high[i], low: q.low[i], close: q.close[i], volume: q.volume?.[i] ?? 0 });
  }
  return out;
}
function aggregate4h(hourly) {
  const out = [];
  for (let i = 0; i + 3 < hourly.length; i += 4) {
    const g = hourly.slice(i, i + 4);
    out.push({ openTimeMs: g[0].openTimeMs, open: g[0].open, high: Math.max(...g.map(c => c.high)), low: Math.min(...g.map(c => c.low)), close: g[3].close, volume: g.reduce((a, c) => a + (c.volume ?? 0), 0) });
  }
  return out;
}

const VARIANTS = [
  ['v2 baseline (min2R, no cap, pin/engulf only)', V2_OPTIONS],
  ['v2 + target cap 3R', { ...V2_OPTIONS, maxRiskReward: 3 }],
  ['v2 + MSS confirmation', { ...V2_OPTIONS, requireMss: true }],
  ['v2 + MSS + cap 3R', { ...V2_OPTIONS, requireMss: true, maxRiskReward: 3 }],
  ['v3 full (MSS+cap+confluence+POC flip)', V3_OPTIONS],
  ['v3 without confluence', { ...V3_OPTIONS, requireZoneConfluence: false }],
  ['v3 without POC flip', { ...V3_OPTIONS, usePocFlipBias: false }],
];

const data = {};
for (const s of SYMBOLS) {
  const entry = await candles(s.yahoo, '15m', '60d');
  const structure = aggregate4h(await candles(s.yahoo, '60m', '6mo'));
  data[s.label] = { entry, structure };
  console.log(`${s.label}: 15m ${entry.length} candles ${new Date(entry[0].openTimeMs).toISOString()} .. ${new Date(entry.at(-1).openTimeMs).toISOString()}, 4H ${structure.length}`);
}

for (const [name, options] of VARIANTS) {
  const all = [];
  const per = [];
  for (const s of SYMBOLS) {
    const { trades, summary } = runWalkForwardBacktest({
      symbol: s.label, structureCandles: data[s.label].structure,
      entryCandles: data[s.label].entry, strategyOptions: options,
    });
    all.push(...trades);
    per.push(`${s.label}: ${summary.trades}t ${summary.wins}W ${summary.totalR}R`);
  }
  const sum = summarize(all);
  const pf = (() => {
    const gw = all.filter(t => t.rMultiple > 0).reduce((a, t) => a + t.rMultiple, 0);
    const gl = Math.abs(all.filter(t => t.rMultiple < 0).reduce((a, t) => a + t.rMultiple, 0));
    return gl > 0 ? (gw / gl).toFixed(2) : 'n/a';
  })();
  console.log(`\n== ${name}`);
  console.log(`TOTAL trades=${sum.trades} wins=${sum.wins} losses=${sum.losses} open=${sum.open} winRate=${sum.winRatePct}% totalR=${sum.totalR} maxDD=${sum.maxDrawdownR}R PF=${pf}`);
  console.log('  ' + per.join(' | '));
  console.log('  bySession ' + JSON.stringify(sum.bySession));
  if (name.startsWith('v3 full') || name.startsWith('v2 baseline')) {
    for (const t of all) console.log(`   ${new Date(t.entryTimeMs).toISOString()} ${t.symbol} ${t.direction} ${t.session} entry=${t.entryPrice} sl=${t.stopLoss} tp=${t.takeProfit} ${t.outcome} ${t.rMultiple}R`);
  }
}
