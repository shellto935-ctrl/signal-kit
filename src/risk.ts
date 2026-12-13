/**
 * Risk / discipline rules — the same rules the trader set for himself:
 * max 2 signals per day, stop for the day after 2 consecutive losses,
 * fixed % risk per trade with lot size fitted to the stop distance.
 */

export interface LotSizeInput {
  symbol: string;
  accountBalance: number;
  riskPercent: number; // e.g. 0.5 = 0.5%
  entryPrice: number;
  stopLoss: number;
  /** USD value of 1.0 price-unit move for 1.00 lot. Defaults per symbol below. */
  contractSize?: number;
  minLot?: number;
  maxLot?: number;
  lotStep?: number;
}

/** Standard contract sizes: forex 100,000 units; gold 100 oz. */
export function contractSizeFor(symbol: string): number {
  const s = symbol.toUpperCase();
  if (s.includes('XAU')) return 100;
  if (s.includes('XAG')) return 5000;
  return 100_000;
}

export interface LotSizeResult {
  lots: number;
  riskAmount: number;
  stopDistance: number;
  /** true if even the minimum lot risks more than the target % */
  exceedsRiskAtMinLot: boolean;
}

export function calculateLots(input: LotSizeInput): LotSizeResult {
  const stopDistance = Math.abs(input.entryPrice - input.stopLoss);
  const riskAmount = (input.accountBalance * input.riskPercent) / 100;
  const contract = input.contractSize ?? contractSizeFor(input.symbol);
  const minLot = input.minLot ?? 0.01;
  const maxLot = input.maxLot ?? 10;
  const step = input.lotStep ?? 0.01;
  if (stopDistance <= 0 || riskAmount <= 0 || contract <= 0) {
    return { lots: 0, riskAmount, stopDistance, exceedsRiskAtMinLot: true };
  }
  const raw = riskAmount / (stopDistance * contract);
  const floored = Math.floor(raw / step + 1e-9) * step; // epsilon: 0.1/0.01 floats to 9.999...
  const lots = Math.min(maxLot, Math.max(minLot, Number(floored.toFixed(2))));
  const actualRisk = lots * stopDistance * contract;
  return {
    lots,
    riskAmount,
    stopDistance,
    exceedsRiskAtMinLot: actualRisk > riskAmount * 1.001
  };
}

/* ---------------- Discipline gate ---------------- */

export interface DisciplineState {
  /** YYYY-MM-DD (UTC) the counters belong to */
  dayKey: string;
  signalsToday: number;
  consecutiveLosses: number;
}

export interface DisciplineLimits {
  maxSignalsPerDay: number;
  maxConsecutiveLosses: number;
}

export const DEFAULT_LIMITS: DisciplineLimits = { maxSignalsPerDay: 2, maxConsecutiveLosses: 2 };

export function dayKeyOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function freshDiscipline(nowMs: number): DisciplineState {
  return { dayKey: dayKeyOf(nowMs), signalsToday: 0, consecutiveLosses: 0 };
}

/** Roll counters over to a new UTC day (consecutive-loss streak resets with the day: "stop for the day"). */
export function rollDiscipline(state: DisciplineState, nowMs: number): DisciplineState {
  return state.dayKey === dayKeyOf(nowMs) ? state : freshDiscipline(nowMs);
}

export function canSignal(
  state: DisciplineState,
  nowMs: number,
  limits: DisciplineLimits = DEFAULT_LIMITS
): { allowed: boolean; reason?: string } {
  const s = rollDiscipline(state, nowMs);
  if (s.signalsToday >= limits.maxSignalsPerDay) {
    return { allowed: false, reason: `daily limit reached (${limits.maxSignalsPerDay} signals)` };
  }
  if (s.consecutiveLosses >= limits.maxConsecutiveLosses) {
    return { allowed: false, reason: `stopped for the day after ${limits.maxConsecutiveLosses} consecutive losses` };
  }
  return { allowed: true };
}

export function recordSignalSent(state: DisciplineState, nowMs: number): DisciplineState {
  const s = rollDiscipline(state, nowMs);
  return { ...s, signalsToday: s.signalsToday + 1 };
}

export function recordOutcome(state: DisciplineState, outcome: 'WIN' | 'LOSS', nowMs: number): DisciplineState {
  const s = rollDiscipline(state, nowMs);
  return { ...s, consecutiveLosses: outcome === 'LOSS' ? s.consecutiveLosses + 1 : 0 };
}
