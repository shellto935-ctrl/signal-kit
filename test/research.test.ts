import { describe, it, expect } from 'vitest';
import type { Candle } from '../src/types.js';
import type { BacktestTrade } from '../src/backtest-engine.js';
import { tradeMetrics } from '../research/metrics.js';
import { adx, tagRegime, regimeBreakdown, tagTrades } from '../research/regime.js';
import { walkForwardWindows, runWalkForward } from '../research/walk-forward.js';
import { lookaheadTest, indicatorStability } from '../research/validation.js';
import { maeMfeSummary } from '../research/mae-mfe.js';

const M15 = 900e3;
const DAY = 24 * 3600e3;

/** Deterministic pseudo-random walk with trend regimes, no lookahead. */
function syntheticCandles(days: number, startPrice = 1.1, seed = 42): Candle[] {
  let s = seed;
  const rand = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const out: Candle[] = [];
  let price = startPrice;
  const base = Date.UTC(2026, 9, 1); // Thu
  for (let i = 0; i < days * 96; i++) {
    const drift = Math.sin(i / (96 * 5)) * 0.00004; // slow regime waves
    const open = price;
    const close = open + drift + (rand() - 0.5) * 0.0012;
    const high = Math.max(open, close) + rand() * 0.0005;
    const low = Math.min(open, close) - rand() * 0.0005;
    out.push({ openTimeMs: base + i * M15, open, high, low, close, volume: 100 + rand() * 100 });
    price = close;
  }
  return out;
}

function aggregate(candles: Candle[], group: number): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i + group - 1 < candles.length; i += group) {
    const g = candles.slice(i, i + group);
    out.push({
      openTimeMs: g[0].openTimeMs, open: g[0].open,
      high: Math.max(...g.map((c) => c.high)), low: Math.min(...g.map((c) => c.low)),
      close: g[g.length - 1].close, volume: g.reduce((a, c) => a + (c.volume ?? 0), 0)
    });
  }
  return out;
}

const trade = (over: Partial<BacktestTrade>): BacktestTrade => ({
  symbol: 'EUR/USD', direction: 'UP', entryPrice: 1.1, stopLoss: 1.095,
  takeProfit: 1.11, entryTimeMs: Date.UTC(2026, 10, 2), session: 'London',
  outcome: 'WIN', rMultiple: 2, grossR: 2.1, costR: 0.1, maeR: -0.4, mfeR: 2.2,
  ...over
});

describe('research metrics', () => {
  it('profit factor, expectancy, drawdown from net R', () => {
    const m = tradeMetrics([
      trade({ rMultiple: 2 }), trade({ outcome: 'LOSS', rMultiple: -1.1 }),
      trade({ outcome: 'LOSS', rMultiple: -1.1 }), trade({ rMultiple: 2 })
    ]);
    expect(m.profitFactor).toBeCloseTo(4 / 2.2, 3);
    expect(m.expectancyR).toBeCloseTo(0.45, 3);
    expect(m.maxDrawdownR).toBeCloseTo(2.2, 3);
    expect(m.maxConsecutiveLosses).toBe(2);
  });
});

describe('regime tagging', () => {
  it('ADX is high in a clean trend, low in chop; tag uses only past candles', () => {
    const trend: Candle[] = [];
    for (let i = 0; i < 300; i++) {
      const p = 1.1 + i * 0.001;
      trend.push({ openTimeMs: i * M15, open: p, high: p + 0.0012, low: p - 0.0002, close: p + 0.001, volume: 100 });
    }
    expect(adx(trend, 14)).toBeGreaterThan(25);

    const entry = syntheticCandles(40);
    const at = entry[2000].openTimeMs + M15;
    const tagA = tagRegime(entry, at);
    const tagB = tagRegime(entry.slice(0, 2001), at); // future removed
    expect(tagA).toEqual(tagB); // no future data in the tag
    expect(tagA.atr).toBeGreaterThan(0);
  });

  it('regime breakdown groups expectancy', () => {
    const entry = syntheticCandles(40);
    const tagged = tagTrades([trade({}), trade({ outcome: 'LOSS', rMultiple: -1.1 })], entry);
    const bd = regimeBreakdown(tagged);
    expect(Object.values(bd.byRegime).reduce((s, m) => s + m.trades, 0)).toBe(2);
  });
});

describe('walk-forward', () => {
  it('windows roll without test overlap when step = test', () => {
    const from = Date.UTC(2026, 9, 1);
    const spans = walkForwardWindows(from, from + 60 * DAY, 21, 7, 7);
    expect(spans.length).toBeGreaterThanOrEqual(5);
    for (let i = 1; i < spans.length; i++) {
      expect(spans[i].testStartMs).toBe(spans[i - 1].testEndMs);
      expect(spans[i].trainStartMs).toBe(spans[i].testStartMs - 21 * DAY);
    }
  });

  it('runs end-to-end on synthetic data, counts only test-window entries', () => {
    const entry = syntheticCandles(60);
    const structure = aggregate(entry, 16);
    const r = runWalkForward('EUR/USD', structure, entry, { trainDays: 21, testDays: 7, stepDays: 7 });
    expect(r.windows.length).toBeGreaterThanOrEqual(5);
    for (const w of r.windows) {
      for (const t of w.trades) {
        expect(t.entryTimeMs).toBeGreaterThanOrEqual(w.testStartMs);
        expect(t.entryTimeMs).toBeLessThan(w.testEndMs);
        expect(t.maeR).toBeLessThanOrEqual(0);
        expect(t.mfeR).toBeGreaterThanOrEqual(0);
        expect(t.regimeTag.regime).toBeDefined();
      }
    }
    expect(r.combined.trades).toBe(r.windows.reduce((s, w) => s + w.metrics.trades, 0));
  });
});

describe('lookahead + stability', () => {
  it('truncate test passes: pre-truncation trades identical without future data', () => {
    const entry = syntheticCandles(60);
    const structure = aggregate(entry, 16);
    const r = lookaheadTest('EUR/USD', structure, entry, {});
    expect(r.mismatches).toEqual([]);
    expect(r.passed).toBe(true);
  });

  it('indicator stability reports drift across history lengths', () => {
    const entry = syntheticCandles(60);
    const structure = aggregate(entry, 16);
    const r = indicatorStability('EUR/USD', structure, entry, [100, 320, 1000]);
    expect(r.rows).toHaveLength(3);
    expect(r.maxDriftPct.atr).not.toBeNull();
    // ATR(14) uses only last 14 candles: identical regardless of history
    expect(r.maxDriftPct.atr).toBe(0);
  });
});

describe('MAE/MFE', () => {
  it('summarises excursions and losses that reached +1R', () => {
    const s = maeMfeSummary([
      trade({ outcome: 'LOSS', rMultiple: -1.1, maeR: -1.05, mfeR: 1.4 }),
      trade({ outcome: 'LOSS', rMultiple: -1.1, maeR: -1.02, mfeR: 0.3 }),
      trade({ outcome: 'WIN', rMultiple: 2, maeR: -0.9, mfeR: 2.3 })
    ]);
    expect(s.lossesThatReached1R).toBe(1);
    expect(s.lossesThatReached1RPct).toBe(50);
    expect(s.winsNearlyStopped).toBe(1);
    expect(s.avgMfeR).toBeGreaterThan(1);
  });
});
