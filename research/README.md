# SignalKit research engine

Observation only. Nothing here changes strategy, entry, or risk rules, and
nothing here trades. Built 2026-12-21 from the GPT review priorities:
measure first, filter later.

## Run

```bash
npm run research        # build + run on Yahoo public data, save experiment JSON
npm run check:research  # typecheck research/ + src/
npm test                # includes test/research.test.ts
```

Data: Yahoo Finance chart API (EURUSD=X, GBPUSD=X, GC=F gold-futures proxy
for XAU/USD), 15m 60d + 1h 6mo aggregated to 4H — same source/method as
`scripts/backtest-v3.mjs`. Every run saves config + full results to
`research/results/<timestamp>-<experiment>.json` (experiment tracker:
change ONE thing per run for ablation comparisons).

## Modules

- `walk-forward.ts` — rolling train/test windows (default 21d train warm-up,
  7d test, 7d step). No parameter tuning, so no test-data leakage; train is
  context only. Costs = spread+commission (`defaultCost`) + 25% slippage
  allowance, deducted in R. Per-window trades/PF/expectancy/maxDD + combined.
- `validation.ts` — lookahead truncate test (full vs truncated data must
  produce identical pre-truncation trades) and indicator stability /
  recursive analysis (ATR, EMA20, ADX, HTF bias, prev-day POC at one
  timestamp across 100/320/1000/3000-candle histories).
- `regime.ts` — per-trade regime TAG (ADX, ATR percentile, EMA slope,
  trend/sideways) using only pre-entry candles + regime-wise expectancy.
  Tagging only, never a filter.
- `mae-mfe.ts` — MAE/MFE summary (engine records excursions per trade in
  `src/backtest-engine.ts`: `maeR`, `mfeR`, `grossR`, `costR`, exit/hold).
- `metrics.ts` — PF, expectancy R, drawdown, streaks from net R.
- `experiment.ts` — saves each run to `research/results/`.

## Honest limits

- ~60 days of 15m data and a handful of V3 trades per symbol: far too few
  to prove or disprove an edge. Treat numbers as pipeline verification.
- Gold is futures proxy data, not broker spot; spread/slippage are modelled
  allowances, not measured fills (EA v4.20 now records real demo fills).
- MAE/MFE from candle extremes; intrabar order unknown.
- ADX uses Wilder smoothing with a simple-mean DX seed (research tag only).
