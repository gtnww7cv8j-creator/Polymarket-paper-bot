// All settings can be overridden with environment variables.
const num = (name: string, def: number): number => {
  const v = process.env[name];
  return v !== undefined && v !== "" && !Number.isNaN(Number(v)) ? Number(v) : def;
};

export const config = {
  // "paper" only. Live trading is deliberately not wired up yet.
  mode: (process.env.MODE ?? "paper").toLowerCase(),
  topTraders: num("TOP_TRADERS", 20),        // follow the top N traders
  leaderboardPeriod: process.env.LEADERBOARD_PERIOD ?? "WEEK", // DAY | WEEK | MONTH | ALL
  tradeUsd: num("TRADE_USD", 5),              // base stake for a trader's typical-size bet
  minStakeUsd: num("MIN_STAKE_USD", 0.01),    // no minimum of our own (Michael, Dec 24); Polymarket US minimum order size still applies
  maxStakeUsd: num("MAX_STAKE_USD", 25),      // never bet more than this on one copy
  maxStakePct: num("MAX_STAKE_PCT", 0.1),     // ...or more than this share of our equity
  startingCash: num("STARTING_CASH", 165),    // paper bankroll
  pollMs: num("POLL_MS", 30_000),             // how often to check traders
  maxTradeAgeSec: num("MAX_TRADE_AGE_SEC", 600), // ignore trades older than this when first seen
  maxDaysToSettle: num("MAX_DAYS_TO_SETTLE", 2), // only copy bets on markets that settle within this many days
  maxPerGamePct: num("MAX_PER_GAME_PCT", 0.25),      // most of the account (cash + open bets) on one bet (market); every add and trader on it counts
  maxPerGameUsd: num("MAX_PER_GAME_USD", 0),         // optional fixed $ cap per bet on top of that (0 = off)
  longShotPrice: num("LONG_SHOT_PRICE", 0),           // optional: picks priced below this get a smaller game cap (0 = off)
  maxLongShotPerGameUsd: num("MAX_LONG_SHOT_PER_GAME_USD", 5), // ...and then the game cap is this instead
  cryptoMaxPct: num("CRYPTO_MAX_PCT", 0.02),         // a crypto bet: at most this share of the account (adds included)
  cryptoMaxOpen: num("CRYPTO_MAX_OPEN", 2),           // at most this many crypto bets open at once
  cryptoMinStakeUsd: num("CRYPTO_MIN_STAKE_USD", 1),  // crypto is exempt from the $5 minimum (2% is under $5)
  maxSlippageUpPct: num("MAX_SLIPPAGE_UP_PCT", 0.03),  // skip if the asking price is more than this ABOVE what the trader paid (Michael: 3%, Dec 22)
  maxSlippagePct: num("MAX_SLIPPAGE_PCT", 0.10),        // skip if it is more than this BELOW what they paid (price moved against the bet)
  budgetUsd: num("BUDGET_USD", 0),                       // Michael's budget: max total paid into open bets. 0 = off. Only change on his word.
  // Polymarket US (Michael, Dec 22): copy only bets Polymarket US also offers, at its real prices, fees taken out.
  usOnly: (process.env.US_ONLY ?? "1") !== "0",
  usApi: process.env.US_API ?? "https://gateway.polymarket.us/v1",
  usMinGapMs: num("US_MIN_GAP_MS", 350),          // space out calls; the gateway rate-limits bursts
  usTakerTheta: num("US_TAKER_THETA", 0.0695),    // API taker fee coefficient (docs.polymarket.us/fees)
  usRebatePct: num("US_REBATE_PCT", 0.7),         // 70% API taker rebate...
  usRebateUntil: process.env.US_REBATE_UNTIL ?? "2027-01-01T04:59:00Z", // ...only through Dec 31 2026, 11:59 PM ET
  // Traders Michael said not to follow (wallet addresses, lowercase). No new buys from them; their sells on bets
  // we already hold are still copied. Flaznorp: Jan 1 2027.
  blockedTraders: (process.env.BLOCKED_TRADERS ?? "0x821dab0565ebf5b327f51db06223fdcfe01acf16").toLowerCase().split(",").map((x) => x.trim()).filter(Boolean),
  minPrice: num("MIN_PRICE", 0.02),           // skip near-certain/near-dead outcomes
  maxPrice: num("MAX_PRICE", 0.98),
  dataApi: process.env.DATA_API ?? "https://data-api.polymarket.com",
  clobApi: process.env.CLOB_API ?? "https://clob.polymarket.com",
  gammaApi: process.env.GAMMA_API ?? "https://gamma-api.polymarket.com",
};
