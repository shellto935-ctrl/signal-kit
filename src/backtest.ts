import { config } from './config.js';
import { fetchCandles, sleep } from './market/twelvedata.js';
import { runWalkForwardBacktest, formatBacktestSummary, summarize, type BacktestTrade } from './backtest-engine.js';

const SYMBOLS = ['EUR/USD', 'GBP/USD', 'XAU/USD'];

/**
 * Live-data walk-forward backtest (v2). No look-ahead: at each 15m close the
 * strategy only sees candles that had closed by then. Spread/commission
 * costs are deducted. Twelve Data free tier caps 15m history at ~5000
 * candles (~52 days), so treat results as a small sample — a strategy is
 * only proven over hundreds of trades, ideally 1-2 years of data.
 */
export async function runBacktest(): Promise<void> {
  console.log(`[backtest] walk-forward, days=${config.BACKTEST_DAYS}, symbols=${SYMBOLS.join(',')}`);
  const allTrades: BacktestTrade[] = [];
  for (const symbol of SYMBOLS) {
    try {
      const structureCandles = await fetchCandles(config.TWELVEDATA_API_KEY, symbol, '4h', Math.min(config.BACKTEST_DAYS * 6 + 120, 5000));
      await sleep(8000);
      const entryCandles = await fetchCandles(config.TWELVEDATA_API_KEY, symbol, '15min', Math.min(config.BACKTEST_DAYS * 96 + 120, 5000));
      await sleep(8000);
      const { trades, summary } = runWalkForwardBacktest({
        symbol,
        structureCandles,
        entryCandles,
        strategyOptions: { htfMode: config.HTF_MODE }
      });
      allTrades.push(...trades);
      console.log('[backtest] ' + formatBacktestSummary(symbol, summary));
    } catch (err) {
      console.error(`[backtest] failed for ${symbol}:`, err);
    }
  }
  console.log('[backtest] COMBINED ' + formatBacktestSummary('ALL', summarize(allTrades)));
  console.log('[backtest] Past results do not guarantee future profit. Small samples prove nothing.');
}
