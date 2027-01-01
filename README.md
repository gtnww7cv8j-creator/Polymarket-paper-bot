# Polymarket copy bot (paper trading)

Built from the video **"Full Polymarket Bot Build | Claude Code Tutorial"** (Sharbel A., April 2026,
https://www.youtube.com/watch?v=-F0dZ2GxSuA). Same design as the video, with one big difference:
**it trades with fake money.** No wallet, keys, or deposit needed.

## What it does (matches the video)
- Pulls Polymarket's leaderboard, keeps traders with volume > 0, and follows the **top 20 by this week's P&L**.
- Polls each trader's recent trades **every 30 seconds**.
- New **buy** → copies it, sized like the trader: a bet that is 3x their usual size gets 3x our $5 base stake.
  Stakes stay between $1 and $25 and never exceed 10% of the paper account. (The video used a flat $5.)
- New **sell** → sells the same *fraction* of our position that the trader sold of theirs. Sells with no matching position are skipped.
- Logs every trade (filled, skipped, failed) to `data/trades.json`. One bad trade never stops the loop.
- **Auto-redeems** positions when their market resolves (paper payout of $1 or $0 per share).
- Separate **dashboard** with total P&L, win rate, winners/losers, trade counts, the trade log, and a Start/Stop button. Refreshes every 5 seconds.

## Differences from the video
- The video uses the sponsor's **Bullpen CLI** with a real ~$99 account. This version reads Polymarket's own public APIs
  directly (no sign-up), and simulates buys at the real asking price (sells at the midpoint).
- Paper bankroll starts at **$100**. Change it with `STARTING_CASH`.
- Skips trades older than 10 minutes when first seen, and outcomes priced below 2¢ or above 98¢.
- Skips a buy when the asking price is more than 3% above what the trader paid (MAX_SLIPPAGE_UP_PCT), more than 10% below it (MAX_SLIPPAGE_PCT), or when no one is selling.
- Optional budget (BUDGET_USD, off by default; set only on Michael's word): max total paid into open bets; buys that would exceed it are skipped.
## Polymarket US mode (on by default since Dec 22, 2026)
Copies only bets that **Polymarket US** also offers (same game, same kind of bet, same line), and simulates them
there: every buy and sell walks the real order book for the full size (hundredths of a contract, market minimum
respected, partial fill if the book runs out), open bets are valued at what selling all of them would net, and it takes its
API taker fee out of every buy and sell (0.0695 x contracts x price x (1 - price), with the 70% rebate only until
Dec 31, 2026; banker's rounding to the cent per order). Settles from Polymarket US. Daily temperature bets are copied only when Polymarket US has the same airport station, day and exact range (it settles on the NWS daily climate report, the regular site on hourly METAR readings). The 3% slippage rule uses the average fill price. Sports only for now (winner, full-game spread, full-game total); esports
maps, weather, crypto and politics are skipped as "not offered on Polymarket US". Turn off with `US_ONLY=0`.
Bets opened before the switch keep using international prices until they settle.

- **One buy per bet** (Michael, Dec 29): once a bet is bought, later buys of it (any trader, adds, live) are skipped, and a bet that was sold is never bought again. The 25% cap applies to that single buy.
- **Blocked traders** (`BLOCKED_TRADERS`, wallet addresses): no new buys copied from them; their sells on bets we already hold are still copied. Currently Flaznorp (Jan 1, 2027).
- **Live trading is not wired up.** `MODE=live` refuses to run.

## Running on GitHub (Mac can be off)
`.github/workflows/paper-bot.yml` runs the bot on GitHub's servers in ~6-hour shifts, checking traders every 30 seconds.
Every minute it commits the paper account to `data/` and a readable summary to **[data/REPORT.md](data/REPORT.md)**.
To start it by hand: Actions tab → paper-bot → Run workflow. To stop it: Actions tab → paper-bot → ⋯ → Disable workflow.

## Run it locally (Node 22.18+ — no `npm install` needed)
```bash
cd polymarket-bot
npm run leaders      # see who it would follow right now
npm run dashboard    # open http://localhost:3000 and press "Start bot"
# or run the bot directly in a terminal:
npm run bot
npm run reset        # wipe the paper account and start over
```

## Settings (environment variables)
| Variable | Default | Meaning |
|---|---|---|
| `TOP_TRADERS` | 20 | How many leaders to follow |
| `LEADERBOARD_PERIOD` | WEEK | DAY, WEEK, MONTH or ALL (ALL counts realized P&L only) |
| `TRADE_USD` | 5 | Base stake for a trader's typical-size bet |
| `MIN_STAKE_USD` / `MAX_STAKE_USD` | 0.01 / 25 | No minimum of our own (Polymarket US minimum order size applies); no single copy over $25 |
| `MAX_STAKE_PCT` | 0.1 | Max share of equity per copy |
| `STARTING_CASH` | 165 | Paper bankroll (applies after `npm run reset`) |
| `POLL_MS` | 30000 | Poll interval |
| `MAX_TRADE_AGE_SEC` | 600 | Ignore trades older than this |
| `MAX_DAYS_TO_SETTLE` | 2 | Only copy bets on markets that settle within this many days |
| `MAX_PER_GAME_PCT` | 0.25 | Most of the account (cash + open bets) on one bet. Every add, trader and live buy on that bet counts; a different bet on the same game (e.g. winner vs over/under) has its own limit |
| `MAX_PER_GAME_USD` | 0 (off) | Optional fixed $ cap per game |
| `LONG_SHOT_PRICE` / `MAX_LONG_SHOT_PER_GAME_USD` | 0 (off) / 5 | Optional smaller game cap for long shots |
| `CRYPTO_MAX_PCT` / `CRYPTO_MAX_OPEN` | 0.02 / 2 | Crypto bets: at most 2% of the account each (adds included), at most 2 open at once |
| `MIN_PRICE` / `MAX_PRICE` | 0.02 / 0.98 | Skip outcomes outside this price band |

Example: `TRADE_USD=10 TOP_TRADERS=5 npm run bot`

## Caveats
Copy-trading lags the leader by up to a poll interval, and paper fills ignore slippage, fees and order-book depth,
so paper results will look better than live ones. The video's own run was 3 wins / 5 losses over a few hours.
Not financial advice.
