# SignalKit v2 — Free discipline-first liquidity-sweep bot (Telegram alerts + MT5 EA)

**One sentence:** watches EUR/USD, GBP/USD and Gold (XAU/USD) for a
liquidity-sweep reversal setup, and either sends a Telegram alert with a
chart image (Node bot) or trades it automatically under strict discipline
rules (MT5 EA, demo-first).

**Honest warning first:** this does **not** guarantee profit or any win
rate. The strategy is a publicly-known ICT/liquidity concept coded up with
risk rules — it is **unproven** until you run it on demo for weeks and
measure the results yourself. Anyone promising guaranteed profit from a
bot is lying to you. The real value here is discipline: max 2 trades/day,
stop after 2 consecutive losses, fixed % risk, no trading outside
London/New York sessions or around high-impact news.

## Two parts

| Part | What it does | Where |
|---|---|---|
| Telegram alert bot (TypeScript) | Alert only, never places orders. Chart PNG + optional Gemini second opinion, result tracking, weekly report | `src/`, run with `npm start` |
| MT5 Expert Advisor (MQL5) | Same rules natively in MT5; can place orders **only if you enable it** — log-only and demo-only by default | `mt5/SignalKitEA.mq5`, guide in `mt5/README.md` |

## What changed in v2
- **Gold stop bug fixed:** stop buffer is ATR-based per symbol (v1 used a
  fixed 0.0002 — effectively zero on gold), with minimum stop distances.
- **Freshness:** reaction must be within the last 2 closed 15m candles and
  price within 0.3R of entry, or the signal is rejected (no stale alerts).
- **Candle-close aligned polling** (30s after each 15m close).
- **Session filter** (London + New York, configurable UTC windows) and
  **news blackout** windows you configure for Fed/CPI/NFP.
- **HTF bias filter:** counter-trend signals rejected or labelled.
- **Discipline in code:** max 2 signals/day, stop after 2 consecutive
  losses, risk % → lot-size calculator (EUR/USD, GBP/USD, XAU/USD).
- **Result tracking:** every signal is stored, TP/SL outcome resolved
  automatically, weekly Bengali summary on Telegram. Survives restarts.
- **Walk-forward backtest** (no look-ahead) with spread/commission costs,
  win rate, avg R, max drawdown, per-symbol/session breakdown.
- **Security:** `/test-alert` and `/run-poll` require a secret token and
  are rate-limited. Dead/unverified third-party AI code removed.

## Quick start (alert bot)
See `SETUP_GUIDE.md`. Short version: `npm install`, set env vars (see
`.env.example`), `npm test`, `npm run build`, `npm start`.
Keep `DRY_RUN=true` until you have seen it behave.

## Quick start (MT5 EA, demo)
See `mt5/README.md` (Bengali + English): compile in MetaEditor, attach to a
**demo** chart, leave `AutoTradeEnabled=false` first (log-only), watch the
Experts log, then enable on demo for a month and measure. Only after a
good demo month should you even consider the smallest paid account at a
firm whose written rules allow EAs.

## Prop-firm warning
Most prop firms ban copying other people's signals/trades, and many ban
running the same EA with identical settings as many other traders.
SignalKit is for **your own account, your own settings, your own
decision**. Verify your firm's current written EA/copy-trading rules
before connecting anything. Breaking them can void the account and any
payout.

## Hosting
- Any small Node host works. Free tiers that sleep (Render/Railway free)
  can miss candle closes — the bot now also exposes a secured
  `POST /run-poll` endpoint so an external cron (e.g. **Cloudflare Workers
  Cron Triggers**, free) can wake it every 15 minutes. Example worker in
  `docs/cloudflare-cron.md`. A full Cloudflare Workers port is future work;
  today the Node process still needs a home.
- Twelve Data free tier: ~800 calls/day. 3 symbols × 2 timeframes every
  15 min ≈ 576/day — fits, but don't add many symbols on the free key.

## Docs
- `SETUP_GUIDE.md` — alert bot setup, env vars, hosting options
- `mt5/README.md` — EA compile/attach/inputs (Bengali + English)
- `CUSTOM_STRATEGY_GUIDE.md` — swap in your own strategy
- `GPT_SETUP_PROMPT.md` — prompt for an AI assistant to set it up for you

## License / usage
Free to copy, modify, and redistribute for your own use. Credit/link back
appreciated but not required. Not financial advice.
