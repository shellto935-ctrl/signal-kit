# SignalKit EA (MT5) — Demo Guide / ডেমো গাইড

⚠️ **আগে ডেমো, পরে সবকিছু।** এই EA লাভের গ্যারান্টি দেয় না। এক মাস
ডেমোতে চালিয়ে ফলাফল মাপো, তারপর সিদ্ধান্ত নাও।
**Demo first.** No profit guarantee. Run it on demo for a month and
measure before risking any money.

## এটা কী করে / What it does
- **v4:** একটা chart-এ বসেই EURUSD, GBPUSD, XAUUSD (গোল্ড), BTCUSD —
  চারটাই নিজে scan করে (`SymbolsList` input)। 4H swing high/low =
  liquidity level, 15m-এ sweep + pin bar/engulfing reaction দেখলে trade নেয়।
  প্রতি নতুন M15 bar-এ Experts log-এ heartbeat লাইন আসে
  (`SignalKit HB <symbol> status=...`), যাতে বোঝা যায় EA বেঁচে আছে আর
  কেন trade হলো/হলো না (outside-session, news-blackout, no-sweep, no-mss,
  no-zone, no-2r-target ইত্যাদি)। Broker-এ কোনো symbol না থাকলে সেটা
  log করে বাদ দিয়ে বাকিগুলো চলতে থাকে।
- নিয়মগুলো কোডের ভেতরে: দিনে সর্বোচ্চ ২টা trade, পরপর ২টা loss হলে
  আজ বন্ধ, daily loss -1% হলে বন্ধ, একবারে একটাই position, London/New
  York session-এর বাইরে trade নয়, news blackout-এ trade নয়, বড়
  trend-এর বিরুদ্ধে trade নয়, stop-loss সবসময় দেখা যাবে (visible SL/TP),
  hedging নেই।
- Default অবস্থায় **order দেয় না** (`AutoTradeEnabled=false`, log-only)
  আর **real account-এ চলবে না** (`RequireDemoAccount=true`)।

## ধাপে ধাপে / Step by step
1. MT5 খোলো, একটা **demo account**-এ login করো (নিজের broker/prop
   firm-এর demo হলেই হবে; টাকা লাগবে না)।
2. MT5-তে `File → Open Data Folder → MQL5 → Experts` ফোল্ডারে
   `SignalKitEA.mq5` ফাইলটা কপি করো।
3. MetaEditor খোলো (MT5-তে F4), ফাইলটা খুলে **Compile** (F7) চাপো।
   নিচে "0 errors" দেখালে ঠিক আছে।
4. MT5-তে ফিরে Navigator-এ Expert Advisors-এর নিচে SignalKitEA দেখবে।
   **একটা** EURUSD M15 chart খুলে শুধু সেটাতেই EA টেনে বসাও — v4 নিজেই
   `SymbolsList`-এর সব symbol scan করে, আলাদা chart লাগবে না। পুরনো
   বাড়তি EURUSD chart থাকলে বন্ধ করে দাও। (Broker-এর symbol নামে suffix
   থাকলে `SymbolsList`-এ সেই নামই লিখতে হবে, যেমন EURUSD.m।)
5. EA বসানোর সময় Inputs দেখবে। প্রথমে সব default রেখে দাও।
   **Algo Trading** বাটনটা MT5-এর উপরে চালু (সবুজ) করো।
6. Experts ট্যাবে log দেখো: "LOG-ONLY mode" লেখা থাকবে। Signal এলে
   log-এ entry/sl/tp/lots দেখাবে, কিন্তু order যাবে না। কয়েকদিন এভাবে দেখো।
7. সব ঠিক মনে হলে EA settings-এ `AutoTradeEnabled=true` করো — **শুধু
   demo account-এ**। এবার সে নিজে order দেবে।
8. এক মাস চালাও। প্রতি সপ্তাহে History ট্যাবে ফলাফল দেখো: কয়টা trade,
   কয়টা win/loss, মোট লাভ/ক্ষতি। কম্পিউটার বন্ধ থাকলে EA চলবে না —
   হয় PC চালু রাখতে হবে, নয়তো VPS লাগবে (পরে ভাবা যাবে; ডেমো পরীক্ষায়
   দিনের বেলা PC চালু থাকলেই চলবে, session-এর সময়টা খেয়াল রেখো)।

## Inputs ব্যাখ্যা / Inputs explained
| Input | মানে / Meaning | Default |
|---|---|---|
| `SymbolsList` | কোন কোন symbol scan করবে (comma দিয়ে) | `EURUSD,GBPUSD,XAUUSD,BTCUSD` |
| `AutoTradeEnabled` | true হলে সত্যি order দেবে / actually place orders | `false` |
| `RequireDemoAccount` | real account-এ trade আটকাবে / block real accounts | `true` |
| `RiskPercent` | প্রতি trade-এ balance-এর কত % risk | `0.25` |
| `MaxRiskAmount` | প্রতি trade-এ ডলারের hard cap; minimum lot-এ cap ছাড়ালে trade বাদ | `25` |
| `MaxDailyLossAmount` | দিনের loss-এর ডলারের hard cap | `50` |
| `MaxTradesPerDay` | দিনে সর্বোচ্চ trade (সব chart মিলিয়ে) | `2` |
| `MaxConsecutiveLosses` | পরপর এত loss হলে আজ বন্ধ | `2` |
| `DailyLossStopPercent` | দিনে equity এত % কমলে বন্ধ | `1.0` |
| `MinRiskReward` | কমপক্ষে 1:2 না হলে trade নয় | `2.0` |
| `RejectCounterTrend` | বড় trend-এর বিরুদ্ধে trade নয় | `true` |
| `LondonStartHour` ইত্যাদি | Session-এর সময়, **broker server time** অনুযায়ী | নিচে দেখো |
| `NewsBlackoutStart/End` | Fed/CPI/NFP-এর সময় বসিয়ে দাও, ওই সময় trade নয় | বন্ধ (0) |

**Session সময় সাবধান:** EA broker-এর server clock দেখে, ঢাকার ঘড়ি না।
MT5-এর Market Watch-এ server time দেখে মিলিয়ে নাও। Default ধরা হয়েছে
server = GMT+3 (অনেক broker এমন): London 10:00–14:00 server ≈ ঢাকা
13:00–17:00, New York 15:00–20:00 server ≈ ঢাকা 18:30–23:00 (আনুমানিক)।
তোমার broker অন্য timezone হলে hour গুলো বদলে দাও। Daylight saving-এ
London/New York-এর সময় ১ ঘণ্টা সরে — তখন আবার মিলিয়ে নিও।

**News blackout:** প্রতি সপ্তাহে economic calendar দেখে বড় news-এর
(Fed, CPI, NFP) সময়টা server time-এ বসিয়ে দাও, যেমন
`NewsBlackoutStart = D'2026.12.16 21:30'`, শেষ ১ ঘণ্টা পরে।

## VPS watchdog (24 ঘণ্টা চালানোর জন্য)
Box pause/resume হলে MT5 মরে যায়। `watchdog.sh` প্রতি ৫ মিনিটে check করে
MT5 বন্ধ থাকলে নিজে আবার চালু করে দেয়। Login/password script-এ লেখা
নেই — নিজে `~/.signalkit-mt5.env` ফাইল বানিয়ে (chmod 600) তাতে
`MT5_LOGIN`, `MT5_PASSWORD`, `MT5_SERVER` রাখতে হয়, তারপর crontab-এ
`*/5 * * * * ~/watchdog.sh` লাইন যোগ করতে হয়। বিস্তারিত script-এর
মাথার comment-এ।

## Prop firm সতর্কতা / Prop-firm warning
- বেশিরভাগ prop firm-এ অন্যের signal/trade copy করা নিষেধ। একই EA
  একই setting-এ হাজার মানুষ চালালে সেটাও copy trading ধরা হতে পারে —
  account বাতিল, payout বন্ধ হতে পারে।
- এই EA শুধু **নিজের account-এ, নিজের setting বদলে** ব্যবহারের জন্য।
  কোনো firm-এ (যেমন যেখানে EA allowed বলা আছে) টাকা দিয়ে account
  কেনার আগে তাদের লিখিত EA/copy-trading নিয়ম নিজে পড়ে যাচাই করো।
- ক্রমটা এমন রাখো: ডেমোতে ১ মাস → ফলাফল ভালো হলে সবচেয়ে ছোট
  account → সেখানেও ১ মাস পরীক্ষা। ধার/পরিবারের টাকা দিয়ে নয়।

## সমস্যা হলে / Troubleshooting
- Compile error: MetaEditor-এর Errors ট্যাবের লেখাটা কপি করে পাঠাও।
- EA বসে কিন্তু কিছু হয় না: Algo Trading চালু আছে কিনা, session-এর
  সময়ের মধ্যে আছো কিনা, Experts log-এ কী লিখছে — এই তিনটা দেখো।
- Signal কম আসবে, এটাই স্বাভাবিক: সপ্তাহে কয়েকটা মাত্র। বেশি trade
  মানেই ভালো না।
