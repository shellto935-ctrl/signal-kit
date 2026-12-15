// SignalKit paper-signal detector: free public data (Yahoo Finance chart API),
// no API keys, no orders. Prints one JSON line: {wake:boolean, reason, signal?}
// State (dedupe + daily discipline + open paper trades) in ~/hooks/state/.
import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { runLiquidityStrategy, V3_OPTIONS } from '../dist/strategy.js';
import { fetchNewsBlackouts, inBlackout, parseBlackoutWindows } from '../dist/filters.js';
import { activeSession } from '../dist/filters.js';
import { calculateLots, canSignal, recordSignalSent, recordOutcome, rollDiscipline, freshDiscipline } from '../dist/risk.js';

const STATE = process.env.HOME + '/hooks/state/signalkit-paper.json';
const JOURNAL = process.env.HOME + '/workspace/signal-kit-v2/paper-journal.jsonl';
const DRY = process.env.HATCH_HOOK_DRY_RUN === '1';
const SYMBOLS = [
  { label: 'EUR/USD', yahoo: 'EURUSD=X' },
  { label: 'GBP/USD', yahoo: 'GBPUSD=X' },
  { label: 'XAU/USD (gold futures proxy)', yahoo: 'GC=F' },
];

function loadState() {
  if (existsSync(STATE)) { try { return JSON.parse(readFileSync(STATE, 'utf8')); } catch {} }
  return { seen: [], discipline: freshDiscipline(Date.now()), open: [] };
}
function saveState(s) { if (!DRY) writeFileSync(STATE, JSON.stringify(s, null, 2)); }

async function candles(yahoo, interval, range) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahoo)}?interval=${interval}&range=${range}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`yahoo ${res.status}`);
  const d = await res.json();
  const r = d?.chart?.result?.[0];
  if (!r?.timestamp) return [];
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
    out.push({ openTimeMs: g[0].openTimeMs, open: g[0].open, high: Math.max(...g.map(c => c.high)), low: Math.min(...g.map(c => c.low)), close: g[3].close, volume: g.reduce((a,c)=>a+(c.volume??0),0) });
  }
  return out;
}
const closedOnly = (cs, ms) => cs.filter(c => c.openTimeMs + ms <= Date.now());

async function main() {
  const now = Date.now();
  const session = activeSession(now);
  // News blackout (v3): free calendar, High-impact USD/EUR/GBP ±30 min,
  // plus manual NEWS_BLACKOUT_WINDOWS. Fail CLOSED for new signals if the
  // calendar cannot be fetched and no cached copy exists (PPI lesson).
  let newsBlocked = false, newsLabel = null;
  const manual = parseBlackoutWindows(process.env.NEWS_BLACKOUT_WINDOWS);
  if (inBlackout(now, manual)) { newsBlocked = true; newsLabel = 'manual blackout'; }
  const state0 = loadState();
  try {
    const cal = await fetchNewsBlackouts();
    state0.newsCache = { fetchedAtMs: now, windows: cal };
    const hit = cal.find(w => now >= w.startMs && now <= w.endMs);
    if (hit) { newsBlocked = true; newsLabel = hit.label; }
  } catch {
    const cache = state0.newsCache;
    if (cache && now - cache.fetchedAtMs < 24 * 3600e3) {
      const hit = cache.windows.find(w => now >= w.startMs && now <= w.endMs);
      if (hit) { newsBlocked = true; newsLabel = hit.label + ' (cached)'; }
    } else if (session) { newsBlocked = true; newsLabel = 'news calendar unavailable, failing closed'; }
  }
  const state = state0;
  state.discipline = rollDiscipline(state.discipline, now);

  // Resolve open paper trades first (TP/SL by latest 15m high/low), even outside session.
  const events = [];
  for (const sym of SYMBOLS) {
    const openHere = state.open.filter(o => o.symbol === sym.label);
    if (!openHere.length && !session) continue;
    let entry;
    try { entry = closedOnly(await candles(sym.yahoo, '15m', '5d'), 15 * 60e3); } catch { continue; }
    if (!entry.length) continue;
    for (const o of openHere) {
      const after = entry.filter(c => c.openTimeMs > o.createdAtMs);
      for (const c of after) {
        const hitSL = o.direction === 'UP' ? c.low <= o.stopLoss : c.high >= o.stopLoss;
        const hitTP = o.direction === 'UP' ? c.high >= o.takeProfit : c.low <= o.takeProfit;
        if (hitSL || hitTP) { // SL first if both in one candle: conservative
          const outcome = hitSL ? 'LOSS' : 'WIN';
          o.outcome = outcome; o.closedAtMs = c.openTimeMs;
          state.discipline = recordOutcome(state.discipline, outcome, now);
          events.push({ type: 'outcome', ...o });
          if (!DRY) appendFileSync(JOURNAL, JSON.stringify({ type: 'outcome', ...o }) + '\n');
          break;
        }
      }
      if (!o.outcome && now - o.createdAtMs > 3 * 24 * 3600e3) {
        o.outcome = 'EXPIRED'; events.push({ type: 'outcome', ...o });
        if (!DRY) appendFileSync(JOURNAL, JSON.stringify({ type: 'outcome', ...o }) + '\n');
      }
    }
    state.open = state.open.filter(o => !o.outcome);

    if (!session || newsBlocked) continue;
    const gate = canSignal(state.discipline, now);
    if (!gate.allowed) continue;
    let structure;
    try { structure = aggregate4h(closedOnly(await candles(sym.yahoo, '60m', '1mo'), 3600e3)); } catch { continue; }
    const sig = runLiquidityStrategy({
      symbol: sym.label, structureCandles: structure, entryCandles: entry.slice(-320),
      alreadySweptOpenTimesMs: new Set(state.seen.filter(s => s.symbol === sym.label).map(s => s.swingMs)),
      nowMs: now, options: V3_OPTIONS,
    });
    if (!sig) continue;
    const key = `${sym.label}:${sig.sweptSwing.openTimeMs}`;
    if (state.seen.some(s => s.key === key)) continue;
    // $5,000 at 0.5% = $25 risk per signal, matching his $20-25 rule (not $50).
    const lots = calculateLots({ symbol: sym.label, accountBalance: 5000, riskPercent: 0.5, entryPrice: sig.entryPrice, stopLoss: sig.stopLoss });
    const rec = {
      type: 'signal', key, symbol: sym.label, direction: sig.direction, session,
      entryPrice: sig.entryPrice, stopLoss: sig.stopLoss, takeProfit: sig.takeProfit,
      sweptLevel: sig.sweptSwing.price, targetTouches: sig.targetSwing.touches, poc: sig.poc ?? null, zoneConfluence: sig.zoneConfluence ?? [], mssConfirmed: !!sig.mssConfirmed,
      rr: Number((Math.abs(sig.takeProfit - sig.entryPrice) / Math.abs(sig.entryPrice - sig.stopLoss)).toFixed(2)),
      lotsFor5kAtHalfPercent25DollarRisk: lots.lots, createdAtMs: now,
    };
    state.seen.push({ key, symbol: sym.label, swingMs: sig.sweptSwing.openTimeMs });
    state.open.push(rec);
    state.discipline = recordSignalSent(state.discipline, now);
    events.push(rec);
    if (!DRY) appendFileSync(JOURNAL, JSON.stringify(rec) + '\n');
    break; // one new signal per poll max
  }
  saveState(state);
  if (events.length) console.log(JSON.stringify({ wake: true, reason: events[0].type === 'signal' ? 'new paper signal' : 'paper trade outcome', events }));
  else console.log(JSON.stringify({ wake: false, reason: newsBlocked ? 'news blackout: ' + newsLabel : session ? 'no setup' : 'outside London/NY session or weekend' }));
}
main().catch((e) => console.log(JSON.stringify({ wake: false, reason: 'detector error: ' + e.message })));
