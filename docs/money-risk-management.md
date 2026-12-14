# Money management ও risk management — SignalKit-এর নিয়ম

উৎস: Robin Sir (Trading Chart)-এর money/risk management class-এর transcript,
ব্যবহারকারী 2026-12-14-এ দিয়েছেন। নিচের নিয়মগুলো সেই class থেকে নেওয়া,
SignalKit EA-তে যেভাবে প্রয়োগ করা হয়েছে তা সহ।

## দুটো জিনিস আলাদা
- **Money management** = trade নেওয়ার আগের হিসাব। মোট capital কতদিন
  টিকিয়ে রাখতে চাও, সেখান থেকে প্রতিদিনের risk বের হয়।
- **Risk management** = trade নেওয়ার পরের জিনিস: position sizing,
  stop loss, target, risk-to-reward, trailing।

## Robin Sir-এর হিসাব (উদাহরণ $1,000 capital)
1. Capital অন্তত ২০ দিন টিকিয়ে রাখার পরিকল্পনা:
   $1,000 ÷ ২০ = **প্রতিদিন সর্বোচ্চ $50 risk** (capital-এর ৫%)।
   এটাই একদিনের trading capital, এর বেশি risk নেওয়া যাবে না।
2. দিনে সর্বোচ্চ ৫টা trade, তাই **প্রতি trade-এ risk $10**
   (capital-এর ১%)। Systematic ভাবে trade নিলে overtrade হয় না।
3. **Risk-to-reward কমপক্ষে 1:2** day trade-এ। Win ratio ৫০% হলেও
   লাভ থাকে: ৫ trade-এ ২ loss (-$20), ১ breakeven, ২ win (+$40)
   = দিনে +$20।
4. Win ratio মাত্র ৩০% হলেও 1:3 RR-এ profitable হওয়া যায়:
   ১০ trade-এ ৭ loss, ৩ win — তবু হিসাব positive।
5. **Stop loss কখনো ছোট রাখা যাবে না।** CFD broker-এর spread/
   fluctuation-এ ছোট stop সহজে hit হয়। Zone বড় করো, lot বড়
   কোরো না — lot size stop-এর দূরত্ব অনুযায়ী risk-এর মধ্যে রাখো।
6. Fresh trade খোঁজো session-এ; না পেলে trade নেই। তাড়াহুড়ো করে
   capital শেষ করা যাবে না — সময় দিলে ছোট capital-ই বড় হয়।
   Realistic expectation রাখো।

## SignalKit demo test-এ প্রয়োগ ($10,000 demo)
Robin Sir-এর হিসাব সরাসরি বসালে: দিনে $500 risk, trade-এ $100।
কিন্তু এটা আমাদের প্রথম test, আর prop-firm-এর daily loss limit
সাধারণত ৩–৫% — তাই আমরা তার চেয়ে অনেক নিরাপদ সীমা রাখছি:

- প্রতি trade risk: **সর্বোচ্চ $25** (balance-এর 0.25%)
- দিনে সর্বোচ্চ loss: **$50** (balance-এর 0.5%), তারপর সেদিন বন্ধ
- দিনে সর্বোচ্চ **২টা trade** (Robin Sir-এর ৫টার চেয়ে কড়া,
  ব্যবহারকারীর নিজের নিয়ম), পরপর ২ loss হলেও বন্ধ
- **MinRiskReward 1:2** — এর কম হলে EA trade নেবে না
- Stop sweep wick-এর বাইরে + ATR buffer; lot size risk থেকে হিসাব

এক মাসের demo ফলাফল ভালো হলে তখন risk বাড়ানোর কথা ভাবা হবে,
তার আগে না।
