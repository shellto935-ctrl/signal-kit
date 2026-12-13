import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Candle, LiquiditySignal } from './types.js';
import type { DisciplineState } from './risk.js';
import { freshDiscipline } from './risk.js';

export type SignalOutcome = 'OPEN' | 'WIN' | 'LOSS' | 'EXPIRED';

export interface StoredSignal {
  id: string;
  symbol: string;
  direction: 'UP' | 'DOWN';
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  createdAtMs: number;
  session?: string;
  counterTrend?: boolean;
  outcome: SignalOutcome;
  outcomeAtMs?: number;
  /** realised result in R multiples (win = +RR, loss = -1), before costs */
  rMultiple?: number;
}

interface StoreData {
  signals: StoredSignal[];
  discipline: DisciplineState;
  sweptBySymbol: Record<string, number[]>;
}

/**
 * Simple JSON file store (no database dependency). Persists signals,
 * discipline counters and already-swept levels across restarts — v1 kept
 * these in memory, so a restart could re-alert the same setup.
 * On ephemeral hosts (free tiers) the file may reset on redeploy; that is
 * acceptable for an alert bot and far better than in-memory only.
 */
export class SignalStore {
  private data: StoreData;

  constructor(private path: string) {
    this.data = this.load();
  }

  private load(): StoreData {
    try {
      if (existsSync(this.path)) {
        const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as StoreData;
        if (parsed && Array.isArray(parsed.signals)) return parsed;
      }
    } catch {
      // corrupt file -> start fresh rather than crash the bot
    }
    return { signals: [], discipline: freshDiscipline(Date.now()), sweptBySymbol: {} };
  }

  private save(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(this.data, null, 2));
  }

  get discipline(): DisciplineState {
    return this.data.discipline;
  }

  setDiscipline(d: DisciplineState): void {
    this.data.discipline = d;
    this.save();
  }

  sweptSet(symbol: string): Set<number> {
    return new Set(this.data.sweptBySymbol[symbol] ?? []);
  }

  markSwept(symbol: string, swingOpenTimeMs: number): void {
    const arr = this.data.sweptBySymbol[symbol] ?? [];
    if (!arr.includes(swingOpenTimeMs)) arr.push(swingOpenTimeMs);
    this.data.sweptBySymbol[symbol] = arr.slice(-200);
    this.save();
  }

  addSignal(signal: LiquiditySignal, session?: string): StoredSignal {
    const stored: StoredSignal = {
      id: `${signal.symbol}:${signal.sweptSwing.openTimeMs}:${signal.reactionCandleIndex}`,
      symbol: signal.symbol,
      direction: signal.direction,
      entryPrice: signal.entryPrice,
      stopLoss: signal.stopLoss,
      takeProfit: signal.takeProfit,
      createdAtMs: signal.createdAtMs,
      session,
      counterTrend: signal.counterTrend,
      outcome: 'OPEN'
    };
    if (!this.data.signals.some((s) => s.id === stored.id)) {
      this.data.signals.push(stored);
      this.save();
    }
    return stored;
  }

  hasSignal(id: string): boolean {
    return this.data.signals.some((s) => s.id === id);
  }

  openSignals(symbol?: string): StoredSignal[] {
    return this.data.signals.filter((s) => s.outcome === 'OPEN' && (!symbol || s.symbol === symbol));
  }

  allSignals(): StoredSignal[] {
    return [...this.data.signals];
  }

  /**
   * Check open signals against candles that closed after the signal.
   * Conservative: if one candle touches both TP and SL, it counts as LOSS
   * (we cannot know which was hit first from OHLC alone).
   * Signals still open after `expireAfterMs` (default 3 days) -> EXPIRED.
   * Returns the signals whose outcome changed.
   */
  updateOutcomes(symbol: string, candles: Candle[], nowMs: number, expireAfterMs = 3 * 24 * 3600 * 1000): StoredSignal[] {
    const changed: StoredSignal[] = [];
    for (const s of this.data.signals) {
      if (s.symbol !== symbol || s.outcome !== 'OPEN') continue;
      const risk = Math.abs(s.entryPrice - s.stopLoss);
      const rr = risk > 0 ? Math.abs(s.takeProfit - s.entryPrice) / risk : 0;
      let resolved: SignalOutcome | null = null;
      let resolvedAt = nowMs;
      for (const c of candles) {
        if (c.openTimeMs <= s.createdAtMs) continue;
        const hitTp = s.direction === 'UP' ? c.high >= s.takeProfit : c.low <= s.takeProfit;
        const hitSl = s.direction === 'UP' ? c.low <= s.stopLoss : c.high >= s.stopLoss;
        if (hitSl) { resolved = 'LOSS'; resolvedAt = c.openTimeMs; break; }
        if (hitTp) { resolved = 'WIN'; resolvedAt = c.openTimeMs; break; }
      }
      if (!resolved && nowMs - s.createdAtMs > expireAfterMs) resolved = 'EXPIRED';
      if (resolved) {
        s.outcome = resolved;
        s.outcomeAtMs = resolvedAt;
        s.rMultiple = resolved === 'WIN' ? Number(rr.toFixed(2)) : resolved === 'LOSS' ? -1 : 0;
        changed.push(s);
      }
    }
    if (changed.length) this.save();
    return changed;
  }
}

/** Bengali weekly summary for Telegram. Honest numbers, no profit claims. */
export function formatWeeklySummary(signals: StoredSignal[], nowMs: number): string {
  const weekAgo = nowMs - 7 * 24 * 3600 * 1000;
  const week = signals.filter((s) => s.createdAtMs >= weekAgo);
  const wins = week.filter((s) => s.outcome === 'WIN');
  const losses = week.filter((s) => s.outcome === 'LOSS');
  const open = week.filter((s) => s.outcome === 'OPEN');
  const expired = week.filter((s) => s.outcome === 'EXPIRED');
  const closed = wins.length + losses.length;
  const totalR = week.reduce((sum, s) => sum + (s.rMultiple ?? 0), 0);
  const winRate = closed ? ((wins.length / closed) * 100).toFixed(0) : '—';
  return [
    '📊 *সাপ্তাহিক রিপোর্ট (শেষ ৭ দিন)*',
    '',
    `মোট signal: ${week.length}`,
    `✅ Win: ${wins.length} | ❌ Loss: ${losses.length} | ⏳ Open: ${open.length} | ⌛ Expired: ${expired.length}`,
    `Win rate (closed): ${winRate}%`,
    `মোট ফলাফল: ${totalR >= 0 ? '+' : ''}${totalR.toFixed(2)}R (spread/commission ছাড়া)`,
    '',
    '⚠️ এটা অতীতের হিসাব, ভবিষ্যতে লাভের গ্যারান্টি নয়।'
  ].join('\n');
}
