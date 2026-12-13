import { timingSafeEqual } from 'node:crypto';

/** Constant-time secret comparison. Empty configured secret = endpoint disabled. */
export function isAuthorized(provided: string | null | undefined, expected: string): boolean {
  if (!expected || !provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Simple in-memory fixed-window rate limiter (per key, e.g. IP). */
export class RateLimiter {
  private hits = new Map<string, { count: number; windowStartMs: number }>();

  constructor(
    private maxHits: number,
    private windowMs: number
  ) {}

  /** Returns true if allowed, false if over the limit. */
  allow(key: string, nowMs = Date.now()): boolean {
    const entry = this.hits.get(key);
    if (!entry || nowMs - entry.windowStartMs >= this.windowMs) {
      this.hits.set(key, { count: 1, windowStartMs: nowMs });
      return true;
    }
    if (entry.count >= this.maxHits) return false;
    entry.count++;
    return true;
  }
}
