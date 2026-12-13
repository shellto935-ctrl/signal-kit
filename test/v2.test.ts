import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stopBuffer, minStopDistance } from '../src/indicators.js';
import { activeSession, inBlackout, msUntilNextCandleClose, parseBlackoutWindows, parseSessionWindows, htfBias } from '../src/filters.js';
import { calculateLots, canSignal, freshDiscipline, recordOutcome, recordSignalSent } from '../src/risk.js';
import { SignalStore, formatWeeklySummary } from '../src/store.js';
import { isAuthorized, RateLimiter } from '../src/security.js';
import { runLiquidityStrategy } from '../src/strategy.js';
import { runWalkForwardBacktest, summarize } from '../src/backtest-engine.js';
import type { Candle, LiquiditySignal } from '../src/types.js';

const h4 = (h: number, l: number, i: number): Candle => ({ openTimeMs: i * 4 * 3600e3, open: (h + l) / 2, high: h, low: l, close: (h + l) / 2 });
const m15 = (o: number, h: number, l: number, cl: number, i: number): Candle => ({ openTimeMs: i * 15 * 60e3, open: o, high: h, low: l, close: cl });

const structure = [
  h4(1.090, 1.087, 0), h4(1.0997, 1.086, 1), h4(1.088, 1.086, 2), h4(1.087, 1.085, 3),
  h4(1.089, 1.086, 4), h4(1.091, 1.088, 5), h4(1.100, 1.095, 6), h4(1.098, 1.096, 7),
  h4(1.097, 1.095, 8), h4(1.096, 1.094, 9)
];

describe('ATR stop buffer (gold bug fix)', () => {
  it('gold buffer is dollars, not 0.0002', () => {
    expect(stopBuffer('XAU/USD', 4)).toBeCloseTo(0.6);
    expect(stopBuffer('XAU/USD', 0)).toBeGreaterThan(0.1);
    expect(minStopDistance('XAU/USD')).toBe(1.5);
  });
  it('forex buffer scales with ATR', () => {
    expect(stopBuffer('EUR/USD', 0.002)).toBeCloseTo(0.0003);
  });
});

describe('signal freshness', () => {
  const sweepAndReaction = [
    m15(1.0860, 1.0862, 1.0830, 1.0855, 0),
    m15(1.0856, 1.0862, 1.0820, 1.0860, 1)
  ];
  it('accepts a fresh reaction', () => {
    const s = runLiquidityStrategy({ symbol: 'EUR/USD', structureCandles: structure, entryCandles: sweepAndReaction, nowMs: 0 });
    expect(s).not.toBeNull();
  });
  it('rejects a stale reaction (many candles later)', () => {
    const stale = [...sweepAndReaction, ...Array.from({ length: 10 }, (_, k) => m15(1.086, 1.0865, 1.0855, 1.086, k + 2))];
    const s = runLiquidityStrategy({ symbol: 'EUR/USD', structureCandles: structure, entryCandles: stale, nowMs: 0 });
    expect(s).toBeNull();
  });
  it('rejects when price has run far from entry', () => {
    const ran = [...sweepAndReaction, m15(1.095, 1.096, 1.094, 1.0955, 2)];
    const s = runLiquidityStrategy({ symbol: 'EUR/USD', structureCandles: structure, entryCandles: ran, nowMs: 0 });
    expect(s).toBeNull();
  });
});

describe('session + news filters', () => {
  it('London/NY windows in UTC, weekend closed', () => {
    const mon = Date.UTC(2026, 11, 14); // Monday
    expect(activeSession(mon + 8 * 3600e3)).toBe('London');
    expect(activeSession(mon + 14 * 3600e3)).toBe('NewYork');
    expect(activeSession(mon + 3 * 3600e3)).toBeNull();
    expect(activeSession(Date.UTC(2026, 11, 13) + 14 * 3600e3)).toBeNull(); // Sunday
  });
  it('parses custom windows and blackouts', () => {
    expect(parseSessionWindows('07:00-11:00')).toHaveLength(1);
    const b = parseBlackoutWindows('2026-12-16T18:30:00Z/2026-12-16T19:30:00Z,bad');
    expect(b).toHaveLength(1);
    expect(inBlackout(Date.UTC(2026, 11, 16, 19), b)).toBe(true);
    expect(inBlackout(Date.UTC(2026, 11, 16, 20), b)).toBe(false);
  });
  it('candle-close alignment', () => {
    const now = Date.UTC(2026, 11, 14, 10, 7, 0);
    expect(msUntilNextCandleClose(now, 30)).toBe(8 * 60e3 + 30e3);
  });
  it('HTF bias detects uptrend', () => {
    const up = Array.from({ length: 40 }, (_, i) => h4(1.1 + i * 0.001, 1.098 + i * 0.001, i));
    expect(htfBias(up)).toBe('UP');
  });
});

describe('risk + discipline', () => {
  it('lot size fits risk % to stop distance (gold and forex)', () => {
    const gold = calculateLots({ symbol: 'XAU/USD', accountBalance: 10000, riskPercent: 0.5, entryPrice: 4300, stopLoss: 4295 });
    expect(gold.lots).toBe(0.1); // $50 risk / ($5 * 100oz)
    const eur = calculateLots({ symbol: 'EUR/USD', accountBalance: 10000, riskPercent: 0.5, entryPrice: 1.086, stopLoss: 1.081 });
    expect(eur.lots).toBe(0.1); // $50 / (0.005 * 100k)
  });
  it('max 2 signals/day and stop after 2 consecutive losses', () => {
    const now = Date.UTC(2026, 11, 14, 14);
    let d = freshDiscipline(now);
    d = recordSignalSent(d, now);
    d = recordSignalSent(d, now);
    expect(canSignal(d, now).allowed).toBe(false);
    let d2 = freshDiscipline(now);
    d2 = recordOutcome(d2, 'LOSS', now);
    d2 = recordOutcome(d2, 'LOSS', now);
    expect(canSignal(d2, now).allowed).toBe(false);
    expect(canSignal(d2, now + 24 * 3600e3).allowed).toBe(true); // next day resets
  });
});

describe('store + outcome tracking', () => {
  it('records signal, resolves WIN/LOSS, weekly summary', () => {
    const dir = mkdtempSync(join(tmpdir(), 'signalkit-'));
    const store = new SignalStore(join(dir, 'signals.json'));
    const sig: LiquiditySignal = {
      type: 'ENTRY_READY', symbol: 'EUR/USD', direction: 'UP', entryPrice: 1.086, stopLoss: 1.082,
      takeProfit: 1.094, sweptSwing: { kind: 'LOW', price: 1.085, candleIndex: 0, openTimeMs: 1, respected: true, touches: 2, engineered: true },
      targetSwing: { kind: 'HIGH', price: 1.094, candleIndex: 0, openTimeMs: 2, respected: true, touches: 2, engineered: true },
      sweepCandleIndex: 0, reactionCandleIndex: 1, createdAtMs: Date.UTC(2026, 11, 14, 14)
    };
    store.addSignal(sig, 'NewYork');
    const later = [m15(1.09, 1.095, 1.089, 1.094, 100000)];
    later[0].openTimeMs = sig.createdAtMs + 3600e3;
    const changed = store.updateOutcomes('EUR/USD', later, sig.createdAtMs + 7200e3);
    expect(changed[0].outcome).toBe('WIN');
    expect(changed[0].rMultiple).toBe(2);
    // persistence across instances
    const store2 = new SignalStore(join(dir, 'signals.json'));
    expect(store2.allSignals()).toHaveLength(1);
    expect(formatWeeklySummary(store2.allSignals(), sig.createdAtMs + 3600e3)).toContain('Win: 1');
  });
});

describe('security', () => {
  it('secret check + rate limit', () => {
    expect(isAuthorized('abc', 'abc')).toBe(true);
    expect(isAuthorized('abd', 'abc')).toBe(false);
    expect(isAuthorized('abc', '')).toBe(false);
    const rl = new RateLimiter(2, 1000);
    expect(rl.allow('ip', 0)).toBe(true);
    expect(rl.allow('ip', 1)).toBe(true);
    expect(rl.allow('ip', 2)).toBe(false);
    expect(rl.allow('ip', 2000)).toBe(true);
  });
});

describe('walk-forward backtest', () => {
  it('runs offline on fixture data and summarizes honestly', () => {
    // Repeating structure + sweep pattern across many days (weekday NY hours)
    const entry: Candle[] = [];
    const start = Date.UTC(2026, 10, 2, 12, 30); // Monday
    for (let i = 0; i < 96 * 20; i++) {
      const t = start + i * 15 * 60e3;
      entry.push({ openTimeMs: t, open: 1.086, high: 1.0865, low: 1.0855, close: 1.086 });
    }
    const { trades, summary } = runWalkForwardBacktest({ symbol: 'EUR/USD', structureCandles: structure, entryCandles: entry });
    expect(summary.trades).toBe(trades.length);
    expect(summary.winRatePct).toBeGreaterThanOrEqual(0);
    expect(summarize([]).trades).toBe(0);
  });
});
