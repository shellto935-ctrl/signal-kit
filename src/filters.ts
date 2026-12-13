import type { Candle, Direction } from './types.js';

/* ---------------- Session filter ---------------- */

export interface SessionWindow {
  name: string;
  /** minutes from 00:00 UTC, inclusive */
  startUtcMin: number;
  /** minutes from 00:00 UTC, exclusive */
  endUtcMin: number;
}

/**
 * Default: London morning + New York session, in UTC.
 * Dhaka (UTC+6) equivalents: 13:00–17:00 and 18:30–23:00.
 * Note London/NY clock times shift with daylight saving; adjust via
 * SESSION_WINDOWS_UTC env, e.g. "07:00-11:00,12:30-17:00".
 */
export const DEFAULT_SESSION_WINDOWS: SessionWindow[] = [
  { name: 'London', startUtcMin: 7 * 60, endUtcMin: 11 * 60 },
  { name: 'NewYork', startUtcMin: 12 * 60 + 30, endUtcMin: 17 * 60 }
];

export function parseSessionWindows(spec: string | undefined): SessionWindow[] {
  if (!spec?.trim()) return DEFAULT_SESSION_WINDOWS;
  const out: SessionWindow[] = [];
  for (const part of spec.split(',')) {
    const m = part.trim().match(/^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/);
    if (!m) continue;
    out.push({
      name: `Custom${out.length + 1}`,
      startUtcMin: Number(m[1]) * 60 + Number(m[2]),
      endUtcMin: Number(m[3]) * 60 + Number(m[4])
    });
  }
  return out.length ? out : DEFAULT_SESSION_WINDOWS;
}

/** Returns the session name if `nowMs` is inside a window, else null. Weekends (Sat/Sun UTC) are always closed. */
export function activeSession(nowMs: number, windows: SessionWindow[] = DEFAULT_SESSION_WINDOWS): string | null {
  const d = new Date(nowMs);
  const day = d.getUTCDay();
  if (day === 0 || day === 6) return null;
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  for (const w of windows) {
    if (w.startUtcMin <= w.endUtcMin) {
      if (mins >= w.startUtcMin && mins < w.endUtcMin) return w.name;
    } else if (mins >= w.startUtcMin || mins < w.endUtcMin) {
      return w.name; // window wraps midnight
    }
  }
  return null;
}

/* ---------------- News blackout ---------------- */

export interface BlackoutWindow {
  startMs: number;
  endMs: number;
  label?: string;
}

/**
 * Parse NEWS_BLACKOUT_WINDOWS env: comma-separated ISO ranges, e.g.
 * "2026-12-16T18:30:00Z/2026-12-16T19:30:00Z,2026-12-18T12:00:00Z/2026-12-18T14:00:00Z"
 * (Fed/CPI/NFP times entered manually — no paid calendar API required.)
 */
export function parseBlackoutWindows(spec: string | undefined): BlackoutWindow[] {
  if (!spec?.trim()) return [];
  const out: BlackoutWindow[] = [];
  for (const part of spec.split(',')) {
    const [a, b] = part.trim().split('/');
    const startMs = Date.parse(a);
    const endMs = Date.parse(b);
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
      out.push({ startMs, endMs });
    }
  }
  return out;
}

export function inBlackout(nowMs: number, windows: BlackoutWindow[]): boolean {
  return windows.some((w) => nowMs >= w.startMs && nowMs <= w.endMs);
}

/**
 * Optional calendar fetch stub. Deliberately NOT wired to any paid API.
 * If you later add a free economic-calendar source, implement it here and
 * return BlackoutWindow[] around high-impact events (±30 min). Until then
 * this returns [] and the manual NEWS_BLACKOUT_WINDOWS list is the source.
 */
export async function fetchNewsBlackouts(): Promise<BlackoutWindow[]> {
  return [];
}

/* ---------------- HTF bias ---------------- */

export type HtfBias = 'UP' | 'DOWN' | 'NEUTRAL';

function sma(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const w = values.slice(-period);
  return w.reduce((s, v) => s + v, 0) / period;
}

/**
 * Higher-timeframe bias from structure (4H) candles: price vs SMA20 and
 * SMA20 slope. Both must agree for UP/DOWN, otherwise NEUTRAL.
 */
export function htfBias(structureCandles: Candle[]): HtfBias {
  const closes = structureCandles.map((c) => c.close);
  const now = sma(closes, 20);
  const before = sma(closes.slice(0, -5), 20);
  if (now === null || before === null || closes.length === 0) return 'NEUTRAL';
  const last = closes[closes.length - 1];
  if (last > now && now > before) return 'UP';
  if (last < now && now < before) return 'DOWN';
  return 'NEUTRAL';
}

export function isCounterTrend(direction: Direction, bias: HtfBias): boolean {
  return bias !== 'NEUTRAL' && direction !== bias;
}

/* ---------------- Poll scheduling ---------------- */

/**
 * Milliseconds until the next 15-minute candle close + `offsetSec` seconds
 * (default 30s, so the just-closed candle is available from the data API).
 */
export function msUntilNextCandleClose(nowMs: number, offsetSec = 30): number {
  const period = 15 * 60 * 1000;
  const nextBoundary = Math.floor(nowMs / period) * period + period;
  const target = nextBoundary + offsetSec * 1000;
  return target > nowMs ? target - nowMs : target + period - nowMs;
}
