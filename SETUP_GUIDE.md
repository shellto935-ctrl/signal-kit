# SignalKit v2 — Setup Guide (Telegram alert bot)

**What this is:** a free, self-hosted bot watching EUR/USD, GBP/USD and
Gold (XAU/USD) for a liquidity-sweep + reversal setup (4H liquidity level,
15m sweep + pin-bar/engulfing reaction). On a valid setup it sends a
Telegram message with chart image, entry/stop/target, lot size for your
risk %, and an optional Gemini second opinion. It tracks every signal's
outcome and sends a weekly summary.

**What this is NOT:**
- Not auto-trading. The Node bot never places an order. (The separate MT5
  EA in `mt5/` can, demo-first — see `mt5/README.md`.)
- Not financial advice, not a guaranteed-profitable strategy, no win-rate
  claim. Run it, measure your own results for weeks, then decide.
- Not affiliated with Twelve Data, Telegram, Google, GitHub, Railway or
  Cloudflare — you create your own free accounts.

## What you need (free tiers)
1. GitHub account (code)
2. A place to run Node 20+ (see Hosting below)
3. Twelve Data API key (free) — market data
4. Telegram bot via @BotFather (free)
5. Optional: Gemini API key (free tier) — chart second opinion

## Environment variables
Copy `.env.example` and fill in. Key ones:
- `TWELVEDATA_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`
- `DRY_RUN=true` first (logs instead of sending), then `false`
- `AI_AGENT_ENABLED=true` + `GEMINI_API_KEY` for the AI review (optional)
- `ACCOUNT_BALANCE=10000`, `RISK_PERCENT=0.5` — lot-size suggestions
- `MAX_SIGNALS_PER_DAY=2`, `MAX_CONSECUTIVE_LOSSES=2` — discipline rules
- `SESSION_WINDOWS_UTC=07:00-11:00,12:30-17:00` — London + New York
  (Dhaka: 13:00–17:00 and 18:30–23:00). Adjust for daylight saving.
- `NEWS_BLACKOUT_WINDOWS=2026-12-16T18:30:00Z/2026-12-16T19:30:00Z` —
  comma-separated ISO ranges around Fed/CPI/NFP. Update weekly from an
  economic calendar; no paid API needed.
- `HTF_MODE=reject` (or `label` / `off`) — counter-trend handling
- `TEST_ALERT_SECRET=<long random string>` — required for `/test-alert`
  and `/run-poll`; without it those endpoints are disabled
- `SIGNAL_STORE_PATH=data/signals.json` — result-tracking store

## Run it
```bash
npm install
npm test          # unit tests
npm run check     # typecheck
npm run build
npm start
```
The poller wakes 30 seconds after each 15-minute candle close, checks
session/news/discipline gates, then the strategy.

Test alert (after setting `TEST_ALERT_SECRET`):
```bash
curl -H "x-test-secret: YOUR_SECRET" http://localhost:3000/test-alert
```

Backtest (walk-forward, costs included):
```bash
BACKTEST_ENABLED=true BACKTEST_DAYS=45 npm start
```
Twelve Data free tier caps 15m history at ~5000 candles (~52 days), so
this is a small sample. A strategy is only proven over hundreds of trades.

## Hosting options
- **Your own PC / cheap VPS:** simplest, always on.
- **Railway / Render:** easy deploy from GitHub, but free tiers sleep and
  can miss candle closes; paid tiers (~$5/mo) stay awake.
- **Cloudflare Workers Cron (free) + secured endpoint:** a tiny Worker on
  a 15-minute cron calls `POST /run-poll` with your secret header to wake
  the bot wherever it lives. See `docs/cloudflare-cron.md`. Note: this
  wakes the Node bot; it does not replace it. A full Workers port (with
  D1 storage) is future work.
- **GitHub Actions schedule:** free on public repos but runs can be
  delayed/dropped and it is not meant as a production scheduler. Not
  recommended for live alerts.

## Getting each key
- Twelve Data: twelvedata.com → free signup → API key on dashboard.
- Telegram: message @BotFather → `/newbot` → copy token. Message your bot
  once, then open `https://api.telegram.org/bot<token>/getUpdates` and read
  `chat.id`.
- Gemini: aistudio.google.com/apikey → Create API key.

## Honesty / risk note
Treat every signal as a starting point for your own chart review, not an
instruction. Nobody can promise a win rate or guarantee profit. If you
later use the MT5 EA on a prop account, first verify that firm's written
EA/copy-trading rules — copying others' trades or running identical
settings as many traders can void the account.
