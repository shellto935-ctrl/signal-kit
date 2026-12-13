function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var: ${name}`);
  return v;
}

const bool = (name: string, dflt: boolean) =>
  (process.env[name] ?? String(dflt)).toLowerCase() === 'true';
const num = (name: string, dflt: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && process.env[name] !== undefined ? v : dflt;
};

export const config = {
  PORT: num('PORT', 3000),
  TWELVEDATA_API_KEY: process.env.TWELVEDATA_API_KEY ?? '',
  TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN ?? '',
  TELEGRAM_CHAT_ID: process.env.TELEGRAM_CHAT_ID ?? '',
  GEMINI_API_KEY: process.env.GEMINI_API_KEY ?? '',
  AI_AGENT_ENABLED: bool('AI_AGENT_ENABLED', false),
  DRY_RUN: bool('DRY_RUN', true),
  BACKTEST_ENABLED: bool('BACKTEST_ENABLED', false),
  BACKTEST_DAYS: num('BACKTEST_DAYS', 45),

  // v2 discipline / risk
  ACCOUNT_BALANCE: num('ACCOUNT_BALANCE', 10000),
  RISK_PERCENT: num('RISK_PERCENT', 0.5),
  MAX_SIGNALS_PER_DAY: num('MAX_SIGNALS_PER_DAY', 2),
  MAX_CONSECUTIVE_LOSSES: num('MAX_CONSECUTIVE_LOSSES', 2),

  // v2 filters
  SESSION_FILTER_ENABLED: bool('SESSION_FILTER_ENABLED', true),
  /** UTC windows, e.g. "07:00-11:00,12:30-17:00" (London + New York default) */
  SESSION_WINDOWS_UTC: process.env.SESSION_WINDOWS_UTC ?? '',
  /** ISO ranges, e.g. "2026-12-16T18:30:00Z/2026-12-16T19:30:00Z" for Fed/CPI/NFP */
  NEWS_BLACKOUT_WINDOWS: process.env.NEWS_BLACKOUT_WINDOWS ?? '',
  /** reject | label | off */
  HTF_MODE: (process.env.HTF_MODE ?? 'reject').toLowerCase() as 'reject' | 'label' | 'off',

  // v2 storage + security
  SIGNAL_STORE_PATH: process.env.SIGNAL_STORE_PATH ?? 'data/signals.json',
  /** Required to use /test-alert and /run-poll. If unset, those endpoints are disabled. */
  TEST_ALERT_SECRET: process.env.TEST_ALERT_SECRET ?? ''
};

export function assertLiveConfig() {
  required('TWELVEDATA_API_KEY');
  if (!config.DRY_RUN) {
    required('TELEGRAM_BOT_TOKEN');
    required('TELEGRAM_CHAT_ID');
  }
  if (config.AI_AGENT_ENABLED) {
    required('GEMINI_API_KEY');
  }
}
