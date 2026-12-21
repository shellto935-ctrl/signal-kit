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
#property version   "4.20"
#property strict

#include <Trade/Trade.mqh>
CTrade trade;

//--- Symbols scanned by this ONE chart instance (v4)
input string SymbolsList           = "EURUSD,GBPUSD,XAUUSD,BTCUSD";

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
input int    LondonStartHour       = 10;     // MetaQuotes-Demo server GMT+2 (verified 2026-12-18): 10:00 server = 08:00 UTC
input int    LondonEndHour         = 14;
input int    NewYorkStartHour      = 15;     // 15:00 server = 13:00 UTC
input int    NewYorkEndHour        = 22;

//--- News blackout: automatic high-impact calendar filter + manual window
input bool     UseNewsFilter       = true;   // pause 30 min around high-impact USD/EUR/GBP news
input datetime NewsBlackoutStart   = 0;      // manual extra window, server time
input datetime NewsBlackoutEnd     = 0;

string   g_symbols[];
int      g_atrHandles[];
int      g_emaHandles[];
datetime g_lastBarTimes[];

//+------------------------------------------------------------------+
int OnInit()
{
   trade.SetExpertMagicNumber(MagicNumber);

   // Parse SymbolsList (comma-separated, spaces tolerated).
   string parts[];
   int partCount = StringSplit(SymbolsList, ',', parts);
   ArrayResize(g_symbols, 0);
   for(int i = 0; i < partCount; i++)
   {
      string sym = parts[i];
      StringTrimLeft(sym);
      StringTrimRight(sym);
      if(StringLen(sym) == 0) continue;
      bool dup = false;
      for(int j = 0; j < ArraySize(g_symbols); j++)
         if(g_symbols[j] == sym) dup = true;
      if(!dup)
      {
         int n = ArraySize(g_symbols);
         ArrayResize(g_symbols, n + 1);
         g_symbols[n] = sym;
      }
   }
   if(ArraySize(g_symbols) == 0)
   {
      Print("SignalKit: SymbolsList is empty, nothing to scan.");
      return INIT_FAILED;
   }

   int count = ArraySize(g_symbols);
   ArrayResize(g_atrHandles, count);
   ArrayResize(g_emaHandles, count);
   ArrayResize(g_lastBarTimes, count);
   int usable = 0;
   for(int i = 0; i < count; i++)
   {
      g_atrHandles[i] = INVALID_HANDLE;
      g_emaHandles[i] = INVALID_HANDLE;
      g_lastBarTimes[i] = 0;
      if(!SymbolSelect(g_symbols[i], true))
      {
         PrintFormat("SignalKit: symbol %s not available on this broker, skipping it.", g_symbols[i]);
         continue;
      }
      g_atrHandles[i] = iATR(g_symbols[i], PERIOD_M15, 14);
      g_emaHandles[i] = iMA(g_symbols[i], PERIOD_H4, 20, 0, MODE_EMA, PRICE_CLOSE);
      if(g_atrHandles[i] == INVALID_HANDLE || g_emaHandles[i] == INVALID_HANDLE)
      {
         PrintFormat("SignalKit: indicator handle failed for %s, skipping it.", g_symbols[i]);
         continue;
      }
      usable++;
      PrintFormat("SignalKit: scanning %s (M15 sweep logic).", g_symbols[i]);
   }
   if(usable == 0)
   {
      Print("SignalKit: no usable symbol from SymbolsList on this broker.");
      return INIT_FAILED;
   }
   if(!AutoTradeEnabled)
      Print("SignalKit: LOG-ONLY mode (AutoTradeEnabled=false). No orders will be placed.");
   if(RequireDemoAccount && AccountInfoInteger(ACCOUNT_TRADE_MODE) != ACCOUNT_TRADE_MODE_DEMO)
      Print("SignalKit: RequireDemoAccount=true and this is NOT a demo account. Trading blocked.");
   ReconcileOnInit();
   EventSetTimer(60);
   PrintFormat("SignalKit: timer heartbeat armed chart=%s period=%s", _Symbol, EnumToString(_Period));
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   for(int i = 0; i < ArraySize(g_atrHandles); i++)
      if(g_atrHandles[i] != INVALID_HANDLE) IndicatorRelease(g_atrHandles[i]);
   for(int i = 0; i < ArraySize(g_emaHandles); i++)
      if(g_emaHandles[i] != INVALID_HANDLE) IndicatorRelease(g_emaHandles[i]);
}

//+------------------------------------------------------------------+
//| Helpers                                                          |
//+------------------------------------------------------------------+
bool IsGold(const string symbol) { return StringFind(symbol, "XAU") >= 0; }
bool IsBtc(const string symbol)  { return StringFind(symbol, "BTC") >= 0; }

double MinStopDistance(const string symbol)
{
   if(IsGold(symbol)) return 1.50;
   if(IsBtc(symbol))  return 50.0;   // BTC moves hundreds/day; $50 floor keeps noise out
   if(StringFind(symbol, "JPY") >= 0) return 0.08;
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
         return true; // heartbeat line reports the news blackout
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

int OpenOrdersMine()
{
   int count = 0;
   for(int i = OrdersTotal() - 1; i >= 0; i--)
   {
      ulong ticket = OrderGetTicket(i);
      if(ticket == 0) continue;
      if(OrderGetInteger(ORDER_MAGIC) == MagicNumber) count++;
   }
   return count;
}

// Telemetry only (v4.2): spread metrics. Never used to accept/reject a
// signal — strategy rules and risk caps are unchanged; this records data
// so spread cost can be measured against ATR and stop distance later.
double SpreadPoints(const string symbol)
{
   MqlTick tick;
   if(!SymbolInfoTick(symbol, tick)) return -1;
   double point = SymbolInfoDouble(symbol, SYMBOL_POINT);
   if(point <= 0) return -1;
   return (tick.ask - tick.bid) / point;
}

string SpreadTelemetry(const string symbol, double atr, double slDistance)
{
   double sp = SpreadPoints(symbol);
   double point = SymbolInfoDouble(symbol, SYMBOL_POINT);
   double spreadPrice = (sp >= 0 && point > 0) ? sp * point : -1;
   double toAtr = (spreadPrice >= 0 && atr > 0) ? spreadPrice / atr : -1;
   double toSl  = (spreadPrice >= 0 && slDistance > 0) ? spreadPrice / slDistance : -1;
   return StringFormat("spread_points=%.1f spread_to_atr=%.4f spread_to_sl=%.4f",
                       sp, toAtr, toSl);
}

double AtrValue(int atrHandle)
{
   double buf[];
   if(atrHandle == INVALID_HANDLE) return 0;
   if(CopyBuffer(atrHandle, 0, 1, 1, buf) < 1) return 0;
   return buf[0];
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

// Restart reconciliation (v4.2): after a VPS/MT5 restart, existing EA
// positions/orders must be seen and counted toward the guards, so the EA
// cannot duplicate a trade or exceed caps. Logging + counting only.
void ReconcileOnInit()
{
   int pos = 0, ord = 0;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      if(PositionGetInteger(POSITION_MAGIC) != MagicNumber) continue;
      pos++;
      PrintFormat("SignalKit RECONCILE position ticket=%I64u symbol=%s type=%s lots=%.2f open=%.5f sl=%.5f tp=%.5f profit=%.2f",
                  ticket, PositionGetString(POSITION_SYMBOL),
                  PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY ? "BUY" : "SELL",
                  PositionGetDouble(POSITION_VOLUME), PositionGetDouble(POSITION_PRICE_OPEN),
                  PositionGetDouble(POSITION_SL), PositionGetDouble(POSITION_TP),
                  PositionGetDouble(POSITION_PROFIT));
   }
   for(int i = OrdersTotal() - 1; i >= 0; i--)
   {
      ulong ticket = OrderGetTicket(i);
      if(ticket == 0) continue;
      if(OrderGetInteger(ORDER_MAGIC) != MagicNumber) continue;
      ord++;
      PrintFormat("SignalKit RECONCILE pending-order ticket=%I64u symbol=%s type=%d lots=%.2f price=%.5f sl=%.5f tp=%.5f",
                  ticket, OrderGetString(ORDER_SYMBOL), (int)OrderGetInteger(ORDER_TYPE),
                  OrderGetDouble(ORDER_VOLUME_CURRENT), OrderGetDouble(ORDER_PRICE_OPEN),
                  OrderGetDouble(ORDER_SL), OrderGetDouble(ORDER_TP));
   }
   int openedToday, consecLosses;
   double profitToday;
   TodayStats(openedToday, consecLosses, profitToday);
   PrintFormat("SignalKit RECONCILE summary open_positions=%d pending_orders=%d opened_today=%d/%d consec_losses=%d profit_today=%.2f",
               pos, ord, openedToday, MaxTradesPerDay, consecLosses, profitToday);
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

double CalcLots(const string symbol, double entry, double sl)
{
   double dist = MathAbs(entry - sl);
   if(dist <= 0) return 0;
   double tickValue = SymbolInfoDouble(symbol, SYMBOL_TRADE_TICK_VALUE);
   double tickSize  = SymbolInfoDouble(symbol, SYMBOL_TRADE_TICK_SIZE);
   if(tickValue <= 0 || tickSize <= 0) return 0;
   double lossPerLot = (dist / tickSize) * tickValue;
   if(lossPerLot <= 0) return 0;
   double riskAmount = MathMin(AccountInfoDouble(ACCOUNT_BALANCE) * RiskPercent / 100.0,
                               MaxRiskAmount);
   double lots = riskAmount / lossPerLot;
   double step = SymbolInfoDouble(symbol, SYMBOL_VOLUME_STEP);
   double minLot = SymbolInfoDouble(symbol, SYMBOL_VOLUME_MIN);
   double maxLot = SymbolInfoDouble(symbol, SYMBOL_VOLUME_MAX);
   if(step > 0) lots = MathFloor(lots / step + 1e-9) * step;
   // Never round UP to the broker minimum: if the minimum lot would risk
   // more than the cap, skip the trade instead of exceeding the risk rule.
   if(lots < minLot) return 0;
   lots = MathMin(maxLot, lots);
   return NormalizeDouble(lots, 2);
}

// HTF bias: +1 up, -1 down, 0 neutral (H4 close vs EMA20 + EMA slope)
int HtfBias(const string symbol, int emaHandleH4)
{
   double ema[];
   if(CopyBuffer(emaHandleH4, 0, 1, 6, ema) < 6) return 0;
   // ema[0] = 5 bars ago ... ema[5] = last closed H4 bar (shift 1 start)
   double lastClose = iClose(symbol, PERIOD_H4, 1);
   if(lastClose > ema[5] && ema[5] > ema[0]) return 1;
   if(lastClose < ema[5] && ema[5] < ema[0]) return -1;
   return 0;
}

struct Swing { double price; bool isHigh; bool engineered; };

// Detect H4 fractal swings on closed bars. rates[] oldest-first, last = forming.
int DetectSwings(const string symbol, const MqlRates &rates[], int closedCount, Swing &out[])
{
   int n = 0;
   ArrayResize(out, 0);
   // ATR tolerance for "touched before" counting
   double atrBuf[];
   double atrH4 = 0;
   int h = iATR(symbol, PERIOD_H4, 14);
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
//| Per-symbol check (v4). Returns true when a signal was handled    |
//| (placed, log-only, or blocked) so scanning stops for this bar.   |
//| status receives the heartbeat reason when no trade was taken.    |
//+------------------------------------------------------------------+
void NoteReason(string &status, int &rank, int newRank, string reason)
{
   if(newRank > rank) { rank = newRank; status = reason; }
}

bool CheckSymbol(const string symbol, int atrHandleM15, int emaHandleH4, string &status)
{
   status = "no-setup";
   int rank = 0;
   MqlRates h4[], m15[];
   int h4Count = CopyRates(symbol, PERIOD_H4, 0, 160, h4);   // oldest first
   int m15Count = CopyRates(symbol, PERIOD_M15, 0, 400, m15); // ~4 days for prev-day POC/zones
   if(h4Count < 40 || m15Count < 40) { status = "not-enough-history"; return false; }
   int h4Closed = h4Count - 1;   // exclude forming candle
   int m15Closed = m15Count - 1;

   Swing swings[];
   int swingCount = DetectSwings(symbol, h4, h4Closed, swings);
   if(swingCount == 0) { status = "no-h4-swing"; return false; }

   double atrBuf[];
   if(CopyBuffer(atrHandleM15, 0, 1, 1, atrBuf) < 1) { status = "atr-not-ready"; return false; }
   double atr = atrBuf[0];
   double buffer = MathMax(atr * StopBufferAtrMultiple, MinStopDistance(symbol) * 0.25);
   int bias = HtfBias(symbol, emaHandleH4);

   // v3 zones: prev-day/session POC (tick volume), LVN, day/prev-day high-low
   int prevFrom, prevTo, todayFrom;
   double prevDayHigh, prevDayLow, todayHigh, todayLow;
   DayRanges(m15, m15Closed, prevFrom, prevTo, todayFrom,
             prevDayHigh, prevDayLow, todayHigh, todayLow);
   double lvn[];
   double prevPoc = (prevFrom >= 0) ? ComputePoc(m15, prevFrom, prevTo, lvn) : 0;
   double lvnToday[];
   double sessionPoc = (todayFrom >= 0) ? ComputePoc(m15, todayFrom, m15Closed, lvnToday) : 0;
   double zoneTol = MathMax(atr * 0.5, MinStopDistance(symbol));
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
      if(RejectCounterTrend && bias != 0 && direction != bias)
         { NoteReason(status, rank, 1, "counter-trend"); continue; }
      if(pocBias != 0 && direction != pocBias)
         { NoteReason(status, rank, 1, "poc-bias"); continue; }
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
         if(!conf) { NoteReason(status, rank, 2, "no-zone"); continue; }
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
      if(sweepIdx < 0) { NoteReason(status, rank, 3, "no-sweep"); continue; }

      int reactionIdx = -1;
      for(int i = sweepIdx; i < MathMin(m15Closed, sweepIdx + 4); i++)
      {
         bool ok = (direction > 0)
            ? (BullishPin(m15[i]) || (i > 0 && BullishEngulf(m15[i-1], m15[i])))
            : (BearishPin(m15[i]) || (i > 0 && BearishEngulf(m15[i-1], m15[i])));
         if(ok) { reactionIdx = i; break; }
      }
      if(reactionIdx < 0) { NoteReason(status, rank, 4, "no-reaction"); continue; }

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
         if(mssIdx < 0) { NoteReason(status, rank, 5, "no-mss"); continue; }
         entryIdx = MathMax(reactionIdx, mssIdx);
      }
      if(m15Closed - 1 - entryIdx > 2) { NoteReason(status, rank, 6, "stale"); continue; } // freshness

      double entry = m15[entryIdx].close;
      double sl = (direction > 0) ? sweepExtreme - buffer : sweepExtreme + buffer;
      if(MathAbs(entry - sl) < MinStopDistance(symbol))
         sl = (direction > 0) ? entry - MinStopDistance(symbol) : entry + MinStopDistance(symbol);
      double risk = MathAbs(entry - sl);
      if(risk <= 0) { NoteReason(status, rank, 6, "bad-risk"); continue; }

      // Price must not have run away (>0.3R from entry)
      double lastClose = m15[m15Closed - 1].close;
      if(MathAbs(lastClose - entry) > 0.3 * risk) { NoteReason(status, rank, 7, "price-ran"); continue; }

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
      if(tp == 0) { NoteReason(status, rank, 8, "no-2r-target"); continue; }
      if(MaxRiskReward > 0) // v3 cap 1:3
         tp = (direction > 0) ? MathMin(tp, entry + MaxRiskReward * risk)
                              : MathMax(tp, entry - MaxRiskReward * risk);

      double lots = CalcLots(symbol, entry, sl);
      string dirText = direction > 0 ? "BUY" : "SELL";
      PrintFormat("SignalKit SIGNAL %s %s entry=%.5f sl=%.5f tp=%.5f lots=%.2f bias=%d poc=%.5f %s",
                  symbol, dirText, entry, sl, tp, lots, bias, prevPoc,
                  SpreadTelemetry(symbol, atr, risk));

      if(lots <= 0)
      {
         Print("SignalKit: skipped — minimum lot would exceed the risk cap.");
         status = "signal-minlot-over-riskcap";
         return true;
      }
      if(!AutoTradeEnabled)
      {
         Print("SignalKit: log-only mode, order NOT placed.");
         status = "signal-log-only";
         return true;
      }
      if(RequireDemoAccount && AccountInfoInteger(ACCOUNT_TRADE_MODE) != ACCOUNT_TRADE_MODE_DEMO)
      {
         Print("SignalKit: blocked — RequireDemoAccount=true, not a demo account.");
         status = "signal-blocked-not-demo";
         return true;
      }
      // One order across all charts: claim the lock, then re-check state
      // in case another chart ordered while this one was calculating.
      if(!AcquireOrderLock())
      {
         Print("SignalKit: another instance holds the order lock, standing down.");
         status = "signal-lock-held";
         return true;
      }
      if(OpenPositionsMine() > 0) { status = "signal-position-open"; return true; }

      int digits = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);
      sl = NormalizeDouble(sl, digits);
      tp = NormalizeDouble(tp, digits);
      MqlTick reqTick;
      SymbolInfoTick(symbol, reqTick);
      double requestedPrice = (direction > 0) ? reqTick.ask : reqTick.bid;
      double spreadAtEntry = SpreadPoints(symbol);
      ulong sendStartUs = GetMicrosecondCount();
      bool ok;
      if(direction > 0)
         ok = trade.Buy(lots, symbol, 0, sl, tp, "SignalKit sweep");
      else
         ok = trade.Sell(lots, symbol, 0, sl, tp, "SignalKit sweep");
      double latencyMs = (double)(GetMicrosecondCount() - sendStartUs) / 1000.0;
      double filledPrice = trade.ResultPrice();
      double point = SymbolInfoDouble(symbol, SYMBOL_POINT);
      double slippagePoints = (point > 0 && filledPrice > 0)
                              ? (filledPrice - requestedPrice) / point : 0;
      PrintFormat("SignalKit EXEC %s %s lots=%.2f signal_price=%.5f requested=%.5f filled=%.5f slippage_points=%.1f spread_points=%.1f latency_ms=%.1f retcode=%d order=%I64u deal=%I64u %s",
                  symbol, dirText, lots, entry, requestedPrice, filledPrice,
                  slippagePoints, spreadAtEntry, latencyMs,
                  trade.ResultRetcode(), trade.ResultOrder(), trade.ResultDeal(),
                  SpreadTelemetry(symbol, atr, risk));
      if(!ok)
         PrintFormat("SignalKit: order failed retcode=%d %s",
                     trade.ResultRetcode(), trade.ResultRetcodeDescription());
      status = ok ? "signal-order-placed" : "signal-order-failed";
      return true; // one signal per bar across all symbols is enough
   }
   return false;
}

//+------------------------------------------------------------------+
//| Main: once per new M15 bar per symbol, scan every symbol in      |
//| SymbolsList from this one chart. Heartbeat Print per symbol/bar  |
//| so the Experts log shows the EA is alive and why it did/didn't   |
//| trade. Account-wide discipline gates apply before scanning.      |
//+------------------------------------------------------------------+
void ScanNewBars()
{
   // Which symbols have a fresh M15 bar?
   bool anyNew = false;
   bool isNew[];
   ArrayResize(isNew, ArraySize(g_symbols));
   for(int i = 0; i < ArraySize(g_symbols); i++)
   {
      isNew[i] = false;
      if(g_atrHandles[i] == INVALID_HANDLE) continue; // unavailable symbol, logged at init
      datetime barTime = iTime(g_symbols[i], PERIOD_M15, 0);
      if(barTime == 0 || barTime == g_lastBarTimes[i]) continue;
      g_lastBarTimes[i] = barTime;
      isNew[i] = true;
      anyNew = true;
   }
   if(!anyNew) return;

   // Account-wide discipline gates (unchanged caps).
   string gate = "";
   if(OpenPositionsMine() > 0) gate = "position-open";
   else if(OpenOrdersMine() > 0) gate = "pending-order-open";
   else if(!InSession()) gate = "outside-session";
   else if(InNewsBlackout()) gate = "news-blackout";
   else
   {
      int openedToday, consecLosses;
      double profitToday;
      TodayStats(openedToday, consecLosses, profitToday);
      if(openedToday >= MaxTradesPerDay) gate = "max-trades-today";
      else if(consecLosses >= MaxConsecutiveLosses) gate = "consec-losses-stop";
      else
      {
         double dayBal = DayStartBalance();
         double dailyLossLimit = MathMin(dayBal * DailyLossStopPercent / 100.0,
                                         MaxDailyLossAmount);
         if(dayBal > 0 && AccountInfoDouble(ACCOUNT_EQUITY) < dayBal - dailyLossLimit)
            gate = "daily-loss-stop";
      }
   }

   for(int i = 0; i < ArraySize(g_symbols); i++)
   {
      if(!isNew[i]) continue;
      string status = gate;
      bool handled = false;
      if(StringLen(gate) == 0)
         handled = CheckSymbol(g_symbols[i], g_atrHandles[i], g_emaHandles[i], status);
      PrintFormat("SignalKit HB %s bar=%s status=%s %s",
                  g_symbols[i],
                  TimeToString(g_lastBarTimes[i], TIME_DATE | TIME_MINUTES),
                  status,
                  SpreadTelemetry(g_symbols[i], AtrValue(g_atrHandles[i]), 0));
      if(handled) break; // one signal per bar, account-wide
   }
}
// OnTick was not reliably delivered to the EA chart under Wine (found
// 2026-12-21: EA loaded but silent, not scanning). The 60s timer drives
// heartbeat + scanning; OnTick calls the same new-bar guard, so duplicate
// scans cannot happen if tick delivery recovers.
void OnTick()
{
   ScanNewBars();
}

void OnTimer()
{
   for(int i = 0; i < ArraySize(g_symbols); i++)
   {
      if(g_atrHandles[i] == INVALID_HANDLE) continue;
      MqlTick tick;
      if(!SymbolInfoTick(g_symbols[i], tick)) continue;
      PrintFormat("SignalKit HB timer %s bar=%s tick=%s bid=%.5f ask=%.5f server=%s session=%s %s",
                  g_symbols[i],
                  TimeToString(iTime(g_symbols[i], PERIOD_M15, 0), TIME_DATE | TIME_MINUTES),
                  TimeToString(tick.time, TIME_DATE | TIME_SECONDS),
                  tick.bid, tick.ask,
                  TimeToString(TimeCurrent(), TIME_DATE | TIME_SECONDS),
                  InSession() ? "in" : "out",
                  SpreadTelemetry(g_symbols[i], AtrValue(g_atrHandles[i]), 0));
   }
   ScanNewBars();
}
//+------------------------------------------------------------------+
