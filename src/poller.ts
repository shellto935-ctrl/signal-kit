import { config } from './config.js';
import { fetchCandles } from './market/twelvedata.js';
import { runLiquidityStrategy } from './strategy.js';
import { formatSignalMessage } from './format.js';
import { sendTelegramMessage, sendTelegramPhoto } from './telegram.js';
import { buildSignalChartPng } from './chart.js';
import { reviewSignalWithGemini } from './ai-agent.js';
import { activeSession, inBlackout, msUntilNextCandleClose, parseBlackoutWindows, parseSessionWindows } from './filters.js';
import { calculateLots, canSignal, recordOutcome, recordSignalSent } from './risk.js';
import { SignalStore, formatWeeklySummary } from './store.js';

const SYMBOLS = ['EUR/USD', 'GBP/USD', 'XAU/USD'];

export const store = new SignalStore(config.SIGNAL_STORE_PATH);
const sessionWindows = parseSessionWindows(config.SESSION_WINDOWS_UTC || undefined);
const blackouts = parseBlackoutWindows(config.NEWS_BLACKOUT_WINDOWS || undefined);
const limits = { maxSignalsPerDay: config.MAX_SIGNALS_PER_DAY, maxConsecutiveLosses: config.MAX_CONSECUTIVE_LOSSES };

let lastWeeklySummaryDay = '';

export async function pollOnce(nowMs = Date.now()): Promise<void> {
  // Weekly summary on Sunday (UTC), once.
  const dayKey = new Date(nowMs).toISOString().slice(0, 10);
  if (new Date(nowMs).getUTCDay() === 0 && lastWeeklySummaryDay !== dayKey) {
    lastWeeklySummaryDay = dayKey;
    await sendTelegramMessage(formatWeeklySummary(store.allSignals(), nowMs)).catch(() => {});
  }

  const session = config.SESSION_FILTER_ENABLED ? activeSession(nowMs, sessionWindows) : 'AllDay';
  const newsBlocked = inBlackout(nowMs, blackouts);

  for (const symbol of SYMBOLS) {
    try {
      const structureCandles = await fetchCandles(config.TWELVEDATA_API_KEY, symbol, '4h', 120);
      const entryCandles = await fetchCandles(config.TWELVEDATA_API_KEY, symbol, '15min', 120);

      // Result tracking first: resolve open signals, feed discipline gate.
      const changed = store.updateOutcomes(symbol, entryCandles, nowMs);
      for (const c of changed) {
        if (c.outcome === 'WIN' || c.outcome === 'LOSS') {
          store.setDiscipline(recordOutcome(store.discipline, c.outcome, nowMs));
        }
        console.log(`[poller] outcome ${symbol} ${c.outcome} ${c.rMultiple ?? 0}R`);
      }

      if (!session) continue; // outside London/NY — no new signals
      if (newsBlocked) continue; // high-impact news blackout

      const gate = canSignal(store.discipline, nowMs, limits);
      if (!gate.allowed) {
        console.log(`[poller] discipline gate: ${gate.reason}`);
        return; // applies to all symbols
      }

      const signal = runLiquidityStrategy({
        symbol,
        structureCandles,
        entryCandles,
        alreadySweptOpenTimesMs: store.sweptSet(symbol),
        nowMs,
        options: { htfMode: config.HTF_MODE }
      });
      if (!signal) continue;

      const id = `${symbol}:${signal.sweptSwing.openTimeMs}:${signal.reactionCandleIndex}`;
      if (store.hasSignal(id)) continue;

      const lots = calculateLots({
        symbol,
        accountBalance: config.ACCOUNT_BALANCE,
        riskPercent: config.RISK_PERCENT,
        entryPrice: signal.entryPrice,
        stopLoss: signal.stopLoss
      });
      signal.suggestedLots = lots.lots;

      store.addSignal(signal, session);
      store.markSwept(symbol, signal.sweptSwing.openTimeMs);
      store.setDiscipline(recordSignalSent(store.discipline, nowMs));

      const baseMessage = formatSignalMessage(signal);
      try {
        const chartPng = await buildSignalChartPng(entryCandles, signal);
        let caption = baseMessage;
        if (config.AI_AGENT_ENABLED) {
          try {
            const review = await reviewSignalWithGemini(chartPng, signal);
            caption = `${baseMessage}\n\n🤖 *Gemini-এর মতামত (সিদ্ধান্ত তোমার):*\n${review}`;
          } catch (err) {
            console.error(`[poller] AI review failed for ${symbol}:`, err);
          }
        }
        await sendTelegramPhoto(chartPng, caption);
      } catch (err) {
        console.error(`[poller] chart failed for ${symbol}, text-only:`, err);
        await sendTelegramMessage(baseMessage);
      }
      console.log(`[poller] sent signal ${symbol} ${signal.direction} lots=${lots.lots} session=${session}`);
    } catch (err) {
      console.error(`[poller] error for ${symbol}:`, err);
    }
  }
}

/**
 * Candle-close aligned scheduling: wake 30s after each 15m candle closes,
 * instead of v1's arbitrary every-15-minutes timer that could read a
 * half-formed candle.
 */
export function startPoller(): void {
  const schedule = () => {
    const delay = msUntilNextCandleClose(Date.now(), 30);
    console.log(`[poller] next check in ${Math.round(delay / 1000)}s (candle-close aligned)`);
    setTimeout(() => {
      pollOnce().catch((err) => console.error('[poller] fatal', err)).finally(schedule);
    }, delay);
  };
  schedule();
}
