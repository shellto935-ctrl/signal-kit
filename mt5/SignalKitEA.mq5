//+------------------------------------------------------------------+
//| SignalKitEA.mq5                                                  |
//| Liquidity-sweep reversal EA with discipline rules.                |
//| DEMO FIRST. AutoTradeEnabled=false by default (log-only mode).   |
//| No profit guarantee. Only use on your OWN account where the      |
//| firm/broker rules allow EAs. Copying other people's signals or   |
//| running identical settings as many other traders can breach      |
//| prop-firm rules — check your firm's written rules first.         |
//+------------------------------------------------------------------+
#property copyright "SignalKit (free, open-source)"
#property version   "3.00"
#property strict

#include <Trade/Trade.mqh>
CTrade trade;

//--- Safety switches (demo-safe defaults)
input bool   AutoTradeEnabled      = false;  // false = log only, NO orders
input bool   RequireDemoAccount    = true;   // refuse to trade on real account
input long   MagicNumber           = 20261213;

//--- Risk / discipline
input double RiskPercent           = 0.25;   // % of balance risked per trade ($25 on $10k demo)
input double MaxRiskAmount         = 25.0;   // hard cap per trade, account currency
input int    MaxTradesPerDay       = 2;
input int    MaxConsecutiveLosses  = 2;
input double DailyLossStopPercent  = 1.0;    // stop for the day at -1% equity
input double MaxDailyLossAmount    = 50.0;   // hard daily-loss cap, account currency
input double MinRiskReward         = 2.0;    // minimum 1:2 risk-to-reward (money-management rule)
input double MaxRiskReward         = 3.0;    // v3: cap TP at 1:3 (distant targets rarely fill)

//--- Strategy
input int    SwingLookback         = 3;      // H4 fractal lookback
input double StopBufferAtrMultiple = 0.15;   // buffer beyond sweep wick
input bool   RejectCounterTrend    = true;   // HTF (H4 EMA20) bias filter
input bool   RequireMss            = true;   // v3: MSS/CHOCH close through minor swing required
input bool   RequireZoneConfluence = true;   // v3: sweep near POC/LVN/day or prev-day high-low
input bool   UsePocFlipBias        = true;   // v3: prev-day POC flip role bias

//--- Session (BROKER SERVER time hours — check your broker's clock!)
input bool   UseSessionFilter      = true;
input int    LondonStartHour       = 8;      // MetaQuotes-Demo server is GMT+0: 08:00 UTC
input int    LondonEndHour         = 12;
input int    NewYorkStartHour      = 13;     // 13:00 UTC on GMT+0 server
input int    NewYorkEndHour        = 20;

//--- News blackout: automatic high-impact calendar filter + manual window
input bool     UseNewsFilter       = true;   // pause 30 min around high-impact USD/EUR/GBP news
input datetime NewsBlackoutStart   = 0;      // manual extra window, server time
input datetime NewsBlackoutEnd     = 0;

int atrHandleM15;
int emaHandleH4;
datetime lastBarTime = 0;

//+------------------------------------------------------------------+
int OnInit()
{
   trade.SetExpertMagicNumber(MagicNumber);
   atrHandleM15 = iATR(_Symbol, PERIOD_M15, 14);
   emaHandleH4  = iMA(_Symbol, PERIOD_H4, 20, 0, MODE_EMA, PRICE_CLOSE);
   if(atrHandleM15 == INVALID_HANDLE || emaHandleH4 == INVALID_HANDLE)
   {
      Print("SignalKit: indicator handle failed");
      return INIT_FAILED;
   }
   if(!AutoTradeEnabled)
      Print("SignalKit: LOG-ONLY mode (AutoTradeEnabled=false). No orders will be placed.");
   if(RequireDemoAccount && AccountInfoInteger(ACCOUNT_TRADE_MODE) != ACCOUNT_TRADE_MODE_DEMO)
      Print("SignalKit: RequireDemoAccount=true and this is NOT a demo account. Trading blocked.");
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason)
{
   if(atrHandleM15 != INVALID_HANDLE) IndicatorRelease(atrHandleM15);
   if(emaHandleH4  != INVALID_HANDLE) IndicatorRelease(emaHandleH4);
}

//+------------------------------------------------------------------+
//| Helpers                                                          |
//+------------------------------------------------------------------+
bool IsGold() { return StringFind(_Symbol, "XAU") >= 0; }

double MinStopDistance()
{
   if(IsGold()) return 1.50;
   if(StringFind(_Symbol, "JPY") >= 0) return 0.08;
   return 0.0008;
}

bool InSession()
{
   if(!UseSessionFilter) return true;
   MqlDateTime dt;
   TimeToStruct(TimeCurrent(), dt);
   if(dt.day_of_week == 0 || dt.day_of_week == 6) return false;
   int h = dt.hour;
   return (h >= LondonStartHour && h < LondonEndHour) ||
          (h >= NewYorkStartHour && h < NewYorkEndHour);
}

bool InNewsBlackout()
{
   datetime now = TimeCurrent();
   if(NewsBlackoutStart != 0 && NewsBlackoutEnd != 0 &&
      now >= NewsBlackoutStart && now <= NewsBlackoutEnd)
      return true;
   if(!UseNewsFilter) return false;
   // Automatic: high-importance USD/EUR/GBP events within +/-30 minutes.
   MqlCalendarValue values[];
   if(CalendarValueHistory(values, now - 1800, now + 1800) <= 0)
      return false;   // calendar unavailable: do not block trading
   for(int i = 0; i < ArraySize(values); i++)
   {
      MqlCalendarEvent event;
      if(!CalendarEventById(values[i].event_id, event)) continue;
      if(event.importance != CALENDAR_IMPORTANCE_HIGH) continue;
      MqlCalendarCountry country;
      if(!CalendarCountryById(event.country_id, country)) continue;
      if(country.currency == "USD" || country.currency == "EUR" ||
         country.currency == "GBP")
      {
         Print("SignalKit: high-impact ", country.currency, " news near, no trade");
         return true;
      }
   }
   return false;
}

int OpenPositionsMine()
{
   int count = 0;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      if(PositionGetInteger(POSITION_MAGIC) == MagicNumber) // one position at a time, account-wide
         count++;
   }
   return count;
}

datetime DayStart()
{
   MqlDateTime dt;
   TimeToStruct(TimeCurrent(), dt);
   dt.hour = 0; dt.min = 0; dt.sec = 0;
   return StructToTime(dt);
}

// Trades opened today + consecutive losses today, from deal history.
void TodayStats(int &openedToday, int &consecutiveLosses, double &profitToday)
{
   openedToday = 0;
   consecutiveLosses = 0;
   profitToday = 0;
   if(!HistorySelect(DayStart(), TimeCurrent())) return;
   int total = HistoryDealsTotal();
   // deals are chronological; walk and track the loss streak at the end
   for(int i = 0; i < total; i++)
   {
      ulong ticket = HistoryDealGetTicket(i);
      if(ticket == 0) continue;
      if(HistoryDealGetInteger(ticket, DEAL_MAGIC) != MagicNumber) continue;
      // account-wide discipline: counts across all symbols/charts with this magic
      long entry = HistoryDealGetInteger(ticket, DEAL_ENTRY);
      if(entry == DEAL_ENTRY_IN) openedToday++;
      if(entry == DEAL_ENTRY_OUT || entry == DEAL_ENTRY_INOUT)
      {
         double p = HistoryDealGetDouble(ticket, DEAL_PROFIT)
                  + HistoryDealGetDouble(ticket, DEAL_SWAP)
                  + HistoryDealGetDouble(ticket, DEAL_COMMISSION);
         profitToday += p;
         if(p < 0) consecutiveLosses++;
         else if(p > 0) consecutiveLosses = 0;
      }
   }
}

double DayStartBalance()
{
   // Persist the balance at first sight each day (per account+magic).
   string key = StringFormat("SignalKit_%I64d_%I64d_%s",
                             AccountInfoInteger(ACCOUNT_LOGIN), MagicNumber,
                             TimeToString(DayStart(), TIME_DATE));
   if(GlobalVariableCheck(key)) return GlobalVariableGet(key);
   double bal = AccountInfoDouble(ACCOUNT_BALANCE);
   GlobalVariableSet(key, bal);
   return bal;
}

// Cross-chart lock: the same EA on EURUSD/GBPUSD/XAUUSD charts must not
// place simultaneous orders. One chart claims the lock for 120 seconds
// before ordering; the others stand down. Global variables are shared
// across all charts in the terminal.
bool AcquireOrderLock()
{
   string key = StringFormat("SignalKit_lock_%I64d_%I64d",
                             AccountInfoInteger(ACCOUNT_LOGIN), MagicNumber);
   double now = (double)TimeCurrent();
   if(GlobalVariableCheck(key) && now - GlobalVariableGet(key) < 120)
      return false;
   GlobalVariableSet(key, now);
   return true;
}

double CalcLots(double entry, double sl)
{
   double dist = MathAbs(entry - sl);
   if(dist <= 0) return 0;
   double tickValue = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_VALUE);
   double tickSize  = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_SIZE);
   if(tickValue <= 0 || tickSize <= 0) return 0;
   double lossPerLot = (dist / tickSize) * tickValue;
   if(lossPerLot <= 0) return 0;
   double riskAmount = MathMin(AccountInfoDouble(ACCOUNT_BALANCE) * RiskPercent / 100.0,
                               MaxRiskAmount);
   double lots = riskAmount / lossPerLot;
   double step = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);
   double minLot = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN);
   double maxLot = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MAX);
   if(step > 0) lots = MathFloor(lots / step + 1e-9) * step;
   // Never round UP to the broker minimum: if the minimum lot would risk
   // more than the cap, skip the trade instead of exceeding the risk rule.
   if(lots < minLot) return 0;
   lots = MathMin(maxLot, lots);
   return NormalizeDouble(lots, 2);
}

// HTF bias: +1 up, -1 down, 0 neutral (H4 close vs EMA20 + EMA slope)
int HtfBias()
{
   double ema[];
   if(CopyBuffer(emaHandleH4, 0, 1, 6, ema) < 6) return 0;
   // ema[0] = 5 bars ago ... ema[5] = last closed H4 bar (shift 1 start)
   double lastClose = iClose(_Symbol, PERIOD_H4, 1);
   if(lastClose > ema[5] && ema[5] > ema[0]) return 1;
   if(lastClose < ema[5] && ema[5] < ema[0]) return -1;
   return 0;
}

struct Swing { double price; bool isHigh; bool engineered; };

// Detect H4 fractal swings on closed bars. rates[] oldest-first, last = forming.
int DetectSwings(const MqlRates &rates[], int closedCount, Swing &out[])
{
   int n = 0;
   ArrayResize(out, 0);
   // ATR tolerance for "touched before" counting
   double atrBuf[];
   double atrH4 = 0;
   int h = iATR(_Symbol, PERIOD_H4, 14);
   if(h != INVALID_HANDLE && CopyBuffer(h, 0, 1, 1, atrBuf) > 0) atrH4 = atrBuf[0];
   if(h != INVALID_HANDLE) IndicatorRelease(h);
   double tol = atrH4 * 0.3;

   for(int i = SwingLookback; i < closedCount - SwingLookback; i++)
   {
      bool isHigh = true, isLow = true;
      for(int k = i - SwingLookback; k <= i + SwingLookback; k++)
      {
         if(k == i) continue;
         if(rates[k].high > rates[i].high) isHigh = false;
         if(rates[k].low  < rates[i].low)  isLow  = false;
      }
      if(!isHigh && !isLow) continue;
      Swing s;
      s.isHigh = isHigh;
      s.price = isHigh ? rates[i].high : rates[i].low;
      int touches = 1;
      bool inCluster = false;
      for(int j = 0; j < i; j++)
      {
         double level = isHigh ? rates[j].high : rates[j].low;
         bool near = MathAbs(level - s.price) <= tol;
         bool closedThrough = isHigh ? (rates[j].close > s.price) : (rates[j].close < s.price);
         if(near && !closedThrough)
         {
            if(!inCluster) { touches++; inCluster = true; }
         }
         else inCluster = false;
      }
      s.engineered = touches >= 2;
      ArrayResize(out, n + 1);
      out[n++] = s;
   }
   return n;
}

bool BullishPin(const MqlRates &c)
{
   double body = MathAbs(c.close - c.open);
   double lower = MathMin(c.open, c.close) - c.low;
   double range = c.high - c.low;
   return range > 0 && lower >= body * 2 && lower / range > 0.6;
}
bool BearishPin(const MqlRates &c)
{
   double body = MathAbs(c.close - c.open);
   double upper = c.high - MathMax(c.open, c.close);
   double range = c.high - c.low;
   return range > 0 && upper >= body * 2 && upper / range > 0.6;
}
bool BullishEngulf(const MqlRates &p, const MqlRates &c)
{
   return c.close > c.open && p.close < p.open && c.close >= p.open && c.open <= p.close;
}
bool BearishEngulf(const MqlRates &p, const MqlRates &c)
{
   return c.close < c.open && p.close > p.open && c.close <= p.open && c.open >= p.close;
}


//--- v3: volume profile POC from tick volume (MqlRates.tick_volume)
double ComputePoc(const MqlRates &rates[], int fromIdx, int toIdx, double &lvnOut[])
{
   ArrayResize(lvnOut, 0);
   if(toIdx - fromIdx < 8) return 0;
   double lo = DBL_MAX, hi = -DBL_MAX;
   for(int i = fromIdx; i < toIdx; i++)
   { lo = MathMin(lo, rates[i].low); hi = MathMax(hi, rates[i].high); }
   if(hi <= lo) return 0;
   const int bins = 24;
   double width = (hi - lo) / bins;
   double profile[];
   ArrayResize(profile, bins);
   ArrayInitialize(profile, 0);
   for(int i = fromIdx; i < toIdx; i++)
   {
      double weight = (double)rates[i].tick_volume;
      if(weight <= 0) weight = 1; // TPO fallback
      int from = (int)MathMax(0, MathFloor((rates[i].low - lo) / width));
      int to = (int)MathMin(bins - 1, MathFloor((rates[i].high - lo) / width));
      double share = weight / (to - from + 1);
      for(int b = from; b <= to; b++) profile[b] += share;
   }
   int pocBin = 0;
   for(int b = 1; b < bins; b++) if(profile[b] > profile[pocBin]) pocBin = b;
   for(int b = 1; b < bins - 1; b++)
      if(profile[b] < profile[pocBin] * 0.35 && profile[b] <= profile[b-1] && profile[b] <= profile[b+1])
      {
         int n = ArraySize(lvnOut);
         ArrayResize(lvnOut, n + 1);
         lvnOut[n] = lo + (b + 0.5) * width;
      }
   return lo + (pocBin + 0.5) * width;
}

// Day boundaries in server time; rates oldest-first, closedCount excludes forming bar.
void DayRanges(const MqlRates &rates[], int closedCount,
               int &prevFrom, int &prevTo, int &todayFrom,
               double &prevHigh, double &prevLow, double &todayHigh, double &todayLow)
{
   prevFrom = -1; prevTo = -1; todayFrom = -1;
   prevHigh = 0; prevLow = 0; todayHigh = 0; todayLow = 0;
   datetime todayStart = DayStart();
   datetime prevStart = todayStart - 86400;
   for(int i = 0; i < closedCount; i++)
   {
      if(rates[i].time >= prevStart && rates[i].time < todayStart)
      {
         if(prevFrom < 0) { prevFrom = i; prevHigh = rates[i].high; prevLow = rates[i].low; }
         prevTo = i + 1;
         prevHigh = MathMax(prevHigh, rates[i].high);
         prevLow = MathMin(prevLow, rates[i].low);
      }
      if(rates[i].time >= todayStart)
      {
         if(todayFrom < 0) { todayFrom = i; todayHigh = rates[i].high; todayLow = rates[i].low; }
         todayHigh = MathMax(todayHigh, rates[i].high);
         todayLow = MathMin(todayLow, rates[i].low);
      }
   }
}

bool NearLevel(double level, double price, double tol)
{
   return price > 0 && MathAbs(level - price) <= tol;
}

//+------------------------------------------------------------------+
//| Main check, once per new M15 bar                                 |
//+------------------------------------------------------------------+
void OnTick()
{
   datetime barTime = iTime(_Symbol, PERIOD_M15, 0);
   if(barTime == lastBarTime) return;
   lastBarTime = barTime;

   if(OpenPositionsMine() > 0) return;            // one position at a time
   if(!InSession()) return;
   if(InNewsBlackout()) { Print("SignalKit: news blackout, no trade"); return; }

   int openedToday, consecLosses;
   double profitToday;
   TodayStats(openedToday, consecLosses, profitToday);
   if(openedToday >= MaxTradesPerDay) return;
   if(consecLosses >= MaxConsecutiveLosses) return;
   double dayBal = DayStartBalance();
   double dailyLossLimit = MathMin(dayBal * DailyLossStopPercent / 100.0,
                                   MaxDailyLossAmount);
   if(dayBal > 0 && AccountInfoDouble(ACCOUNT_EQUITY) < dayBal - dailyLossLimit)
   {
      Print("SignalKit: daily loss stop hit, no more trades today");
      return;
   }

   MqlRates h4[], m15[];
   int h4Count = CopyRates(_Symbol, PERIOD_H4, 0, 160, h4);   // oldest first
   int m15Count = CopyRates(_Symbol, PERIOD_M15, 0, 400, m15); // ~4 days for prev-day POC/zones
   if(h4Count < 40 || m15Count < 40) return;
   int h4Closed = h4Count - 1;   // exclude forming candle
   int m15Closed = m15Count - 1;

   Swing swings[];
   int swingCount = DetectSwings(h4, h4Closed, swings);
   if(swingCount == 0) return;

   double atrBuf[];
   if(CopyBuffer(atrHandleM15, 0, 1, 1, atrBuf) < 1) return;
   double atr = atrBuf[0];
   double buffer = MathMax(atr * StopBufferAtrMultiple, MinStopDistance() * 0.25);
   int bias = HtfBias();

   // v3 zones: prev-day/session POC (tick volume), LVN, day/prev-day high-low
   int prevFrom, prevTo, todayFrom;
   double prevDayHigh, prevDayLow, todayHigh, todayLow;
   DayRanges(m15, m15Closed, prevFrom, prevTo, todayFrom,
             prevDayHigh, prevDayLow, todayHigh, todayLow);
   double lvn[];
   double prevPoc = (prevFrom >= 0) ? ComputePoc(m15, prevFrom, prevTo, lvn) : 0;
   double lvnToday[];
   double sessionPoc = (todayFrom >= 0) ? ComputePoc(m15, todayFrom, m15Closed, lvnToday) : 0;
   double zoneTol = MathMax(atr * 0.5, MinStopDistance());
   int pocBias = 0;
   if(UsePocFlipBias && prevPoc > 0)
   {
      double lc = m15[m15Closed - 1].close;
      if(lc > prevPoc + zoneTol) pocBias = 1;
      else if(lc < prevPoc - zoneTol) pocBias = -1;
   }

   // Most recent swings first; sweep must be in the last 8 closed M15 bars,
   // reaction within 3 bars after sweep and within last 2 closed bars.
   for(int si = swingCount - 1; si >= 0; si--)
   {
      Swing sw = swings[si];
      int direction = sw.isHigh ? -1 : 1; // sweep high -> sell, sweep low -> buy
      if(RejectCounterTrend && bias != 0 && direction != bias) continue;
      if(pocBias != 0 && direction != pocBias) continue;
      if(RequireZoneConfluence)
      {
         bool conf = NearLevel(sw.price, prevPoc, zoneTol) ||
                     NearLevel(sw.price, sessionPoc, zoneTol) ||
                     NearLevel(sw.price, prevDayHigh, zoneTol) ||
                     NearLevel(sw.price, prevDayLow, zoneTol) ||
                     NearLevel(sw.price, todayHigh, zoneTol) ||
                     NearLevel(sw.price, todayLow, zoneTol);
         for(int b = 0; b < ArraySize(lvn) && !conf; b++)
            conf = NearLevel(sw.price, lvn[b], zoneTol);
         if(!conf) continue;
      }

      int sweepIdx = -1;
      double sweepExtreme = 0;
      for(int i = MathMax(0, m15Closed - 11); i < m15Closed; i++)
      {
         if(sw.isHigh)
         {
            if(m15[i].close > sw.price) { sweepIdx = -2; break; } // clean breakout, invalid
            if(m15[i].high > sw.price && m15[i].close < sw.price)
            { sweepIdx = i; sweepExtreme = m15[i].high; break; }
         }
         else
         {
            if(m15[i].close < sw.price) { sweepIdx = -2; break; }
            if(m15[i].low < sw.price && m15[i].close > sw.price)
            { sweepIdx = i; sweepExtreme = m15[i].low; break; }
         }
      }
      if(sweepIdx < 0) continue;

      int reactionIdx = -1;
      for(int i = sweepIdx; i < MathMin(m15Closed, sweepIdx + 4); i++)
      {
         bool ok = (direction > 0)
            ? (BullishPin(m15[i]) || (i > 0 && BullishEngulf(m15[i-1], m15[i])))
            : (BearishPin(m15[i]) || (i > 0 && BearishEngulf(m15[i-1], m15[i])));
         if(ok) { reactionIdx = i; break; }
      }
      if(reactionIdx < 0) continue;

      int entryIdx = reactionIdx;
      if(RequireMss)
      {
         // Minor swing reference: extreme of 3 bars before the sweep bar.
         double ref = (direction > 0) ? m15[sweepIdx].high : m15[sweepIdx].low;
         bool havePre = false;
         for(int i = MathMax(0, sweepIdx - 3); i < sweepIdx; i++)
         {
            double v = (direction > 0) ? m15[i].high : m15[i].low;
            if(!havePre) { ref = v; havePre = true; }
            else ref = (direction > 0) ? MathMax(ref, v) : MathMin(ref, v);
         }
         int mssIdx = -1;
         for(int i = sweepIdx; i < MathMin(m15Closed, sweepIdx + 7); i++)
         {
            if(direction > 0 && m15[i].close > ref) { mssIdx = i; break; }
            if(direction < 0 && m15[i].close < ref) { mssIdx = i; break; }
         }
         if(mssIdx < 0) continue;
         entryIdx = MathMax(reactionIdx, mssIdx);
      }
      if(m15Closed - 1 - entryIdx > 2) continue; // freshness

      double entry = m15[entryIdx].close;
      double sl = (direction > 0) ? sweepExtreme - buffer : sweepExtreme + buffer;
      if(MathAbs(entry - sl) < MinStopDistance())
         sl = (direction > 0) ? entry - MinStopDistance() : entry + MinStopDistance();
      double risk = MathAbs(entry - sl);
      if(risk <= 0) continue;

      // Price must not have run away (>0.3R from entry)
      double lastClose = m15[m15Closed - 1].close;
      if(MathAbs(lastClose - entry) > 0.3 * risk) continue;

      // Target: nearest opposite engineered swing clearing MinRiskReward
      double tp = 0;
      double bestDist = DBL_MAX;
      for(int t = 0; t < swingCount; t++)
      {
         if(!swings[t].engineered) continue;
         if(direction > 0 && swings[t].isHigh && swings[t].price > entry)
         {
            double d = swings[t].price - entry;
            if(d / risk >= MinRiskReward && d < bestDist) { bestDist = d; tp = swings[t].price; }
         }
         if(direction < 0 && !swings[t].isHigh && swings[t].price < entry)
         {
            double d = entry - swings[t].price;
            if(d / risk >= MinRiskReward && d < bestDist) { bestDist = d; tp = swings[t].price; }
         }
      }
      if(tp == 0) continue;
      if(MaxRiskReward > 0) // v3 cap 1:3
         tp = (direction > 0) ? MathMin(tp, entry + MaxRiskReward * risk)
                              : MathMax(tp, entry - MaxRiskReward * risk);

      double lots = CalcLots(entry, sl);
      string dirText = direction > 0 ? "BUY" : "SELL";
      PrintFormat("SignalKit SIGNAL %s %s entry=%.5f sl=%.5f tp=%.5f lots=%.2f bias=%d poc=%.5f",
                  _Symbol, dirText, entry, sl, tp, lots, bias, prevPoc);

      if(lots <= 0)
      {
         Print("SignalKit: skipped — minimum lot would exceed the risk cap.");
         return;
      }
      if(!AutoTradeEnabled)
      {
         Print("SignalKit: log-only mode, order NOT placed.");
         return;
      }
      if(RequireDemoAccount && AccountInfoInteger(ACCOUNT_TRADE_MODE) != ACCOUNT_TRADE_MODE_DEMO)
      {
         Print("SignalKit: blocked — RequireDemoAccount=true, not a demo account.");
         return;
      }
      // One order across all charts: claim the lock, then re-check state
      // in case another chart ordered while this one was calculating.
      if(!AcquireOrderLock())
      {
         Print("SignalKit: another chart holds the order lock, standing down.");
         return;
      }
      if(OpenPositionsMine() > 0) return;

      int digits = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
      sl = NormalizeDouble(sl, digits);
      tp = NormalizeDouble(tp, digits);
      bool ok;
      if(direction > 0)
         ok = trade.Buy(lots, _Symbol, 0, sl, tp, "SignalKit sweep");
      else
         ok = trade.Sell(lots, _Symbol, 0, sl, tp, "SignalKit sweep");
      if(!ok)
         PrintFormat("SignalKit: order failed retcode=%d %s",
                     trade.ResultRetcode(), trade.ResultRetcodeDescription());
      return; // one signal check per bar is enough
   }
}
//+------------------------------------------------------------------+
