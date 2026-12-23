// Builds data/bets.csv: one row per bet (all copies of the same pick combined), oldest first,
// with stake, payout if it wins, category, trader, current cash-out value and P&L, plus totals.
// Google Sheets can pull it live with =IMPORTDATA("<raw url of data/bets.csv>").
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.ts";
import { loadState, loadTrades, DATA_DIR, type LogEntry } from "./store.ts";

type Row = {
  opened: number; title: string; pick: string; category: string; trader: string;
  cost: number; payout: number | null; cashOut: number; status: string;
};

const CAT_FILE = join(DATA_DIR, "categories.json");
const cache: Record<string, string> = (() => { try { return JSON.parse(readFileSync(CAT_FILE, "utf8")); } catch { return {}; } })();

const SERIES: [RegExp, string][] = [
  [/^nba|^wnba/, "NBA"], [/^nfl/, "NFL"], [/^nhl/, "NHL"], [/^mlb/, "MLB"],
  [/^(cbb|ncaab|cwbb)/, "College Basketball"], [/^(cfb|ncaaf)/, "College Football"],
  [/^(epl|ucl|uel|la-?liga|lal|bundesliga|bun|serie-?a|sea|ligue|fl1|mls|soccer|fifa|uefa|efl|ere|por|tur|bra|arg|mex|spl|elc|fac|cdr|dfb)/, "Soccer"],
  [/^(ufc|mma|boxing)/, "UFC/Boxing"], [/^(atp|wta|tennis)/, "Tennis"], [/^(pga|golf|lpga)/, "Golf"], [/^(f1|nascar|indy)/, "Racing"],
  [/^(cs2|csgo|lol|dota|val|esports)/, "Esports"], [/^(cricket|ipl|t20)/, "Cricket"],
];
const KEYWORDS: [RegExp, string][] = [
  [/\bNBA\b/, "NBA"], [/\bNFL\b|Super Bowl/, "NFL"], [/\bNHL\b|Stanley Cup/, "NHL"], [/\bMLB\b|World Series/, "MLB"],
  [/\bsnow|\brain\b|temperature|hurricane|weather|°/i, "Weather"],
  [/box office|\bgross\b|Rotten Tomatoes|Popcornmeter|Spotify|movie|film|Oscar|Academy Award|Grammy|album|Avengers|Dune|Hunger Games|Netflix|TikTok|YouTube|MrBeast|Taylor Swift/i, "Entertainment"],
  [/\b(CF|FC|AFC|CD)\b|Real Madrid|Benfica|Barcelona|Liverpool|Arsenal|Chelsea|Both Teams to Score|end in a draw/, "Soccer"],
  [/Bitcoin|\bBTC\b|Ethereum|\bETH\b|Solana|crypto|airdrop|public sale|stablecoin/i, "Crypto"],
  [/Trump|Biden|Vance|election|president|governor|Senate|\bHouse\b|Congress|impeach|nominee|Republican|Democrat|voter|parliament|prime minister|Politburo|Supreme Court/i, "Politics"],
  [/Russia|Ukraine|Kyiv|Israel|Iran|Gaza|ceasefire|China|Taiwan|NATO|\bwar\b|prisoner exchange|Malacca/i, "World/Geopolitics"],
  [/\bFed\b|interest rate|rate (cut|hike)|\bbps\b|yield|inflation|\bCPI\b|\bGDP\b|recession|Treasury|US gas|Fear & Greed|stock|S&P|Nasdaq|National Bank|birth rate/i, "Economy/Markets"],
  [/SpaceX|Starship|Tesla|\bAI\b|OpenAI|Anthropic|Google|Apple|Nvidia|Amodei|Altman|Musk/i, "Tech"],
  [/ vs\.? |O\/U|Spread|moneyline/i, "Sports (other)"],
];

async function categoryFor(asset: string, title: string): Promise<string> {
  const key = asset || title;
  if (cache[key]) return cache[key];
  let series = "";
  if (asset) {
    for (const q of ["", "&closed=true"]) {
      try {
        const r = await fetch(`${config.gammaApi}/markets?clob_token_ids=${asset}${q}`, { signal: AbortSignal.timeout(10_000) });
        const m = r.ok ? (await r.json())[0] : null;
        if (m) { const e = (m.events ?? [])[0] ?? {}; series = String(e.seriesSlug ?? e.slug ?? m.slug ?? "").toLowerCase(); break; }
      } catch {}
    }
  }
  const bySeries = SERIES.find(([re]) => re.test(series))?.[1];
  const byWords = KEYWORDS.find(([re]) => re.test(title))?.[1];
  const cat = bySeries ?? byWords ?? "Other";
  cache[key] = cat;
  return cat;
}

export async function writeBetsCsv() {
  const s = loadState(), trades = loadTrades().filter((t) => t.status !== "SKIPPED");
  const nameOf = (w: string) => s.followed.find((l) => l.wallet === w)?.name || "";
  const rows = new Map<string, Row & { shares: number; sold: number; proceeds: number; settled?: "won" | "lost" }>();
  const legacy: Row[] = [];
  // Positions bought during the Mac run (before the bot moved to GitHub): cost and shares at hand-over.
  const carried: Record<string, { cost: number; shares: number; openedAt: number }> = (() => {
    try { return JSON.parse(readFileSync(join(DATA_DIR, "carried.json"), "utf8")); } catch { return {}; } })();

  // Positions carried over from the Mac run have no BUY entries; seed them from the open book.
  const firstBuy = new Map<string, LogEntry>();
  for (const t of trades) if (t.side === "BUY" && t.asset && !firstBuy.has(t.asset)) firstBuy.set(t.asset, t);

  for (const t of trades) {
    if (!t.asset) { // summary rows carried over from the Mac run
      if (t.side === "BUY") continue;
      legacy.push({ opened: t.time, title: t.title, pick: t.outcome, category: "", trader: t.traderName, cost: t.usd - (t.pnl ?? 0),
        payout: t.status === "REDEEMED" && /won/.test(t.reason ?? "") ? t.usd : null, cashOut: t.usd,
        status: t.status === "REDEEMED" ? (/won/.test(t.reason ?? "") ? "Won" : "Lost") : "Sold" });
      continue;
    }
    let r = rows.get(t.asset);
    if (!r) {
      r = { opened: t.time, title: t.title, pick: t.outcome, category: "", trader: t.traderName || nameOf(t.trader),
        cost: 0, payout: 0, cashOut: 0, status: "Open", shares: 0, sold: 0, proceeds: 0 };
      const c = carried[t.asset];
      if (c) { r.opened = c.openedAt; r.cost = c.cost; r.shares = c.shares; r.trader = r.trader || "carried over"; }
      rows.set(t.asset, r);
    }
    if (t.side === "BUY") { r.cost += t.usd; r.shares += t.shares; }
    else if (t.side === "SELL") { r.proceeds += t.usd; r.sold += t.shares; }
    else if (t.side === "REDEEM") { r.proceeds += t.usd; r.settled = /won/.test(t.reason ?? "") ? "won" : "lost"; }
  }
  for (const p of Object.values(s.positions)) if (!rows.has(p.asset)) {
    const c = carried[p.asset];
    rows.set(p.asset, { opened: c?.openedAt ?? p.openedAt, title: p.title, pick: p.outcome, category: "", trader: nameOf(p.copiedFrom) || "carried over",
      cost: c?.cost ?? p.cost, payout: 0, cashOut: 0, status: "Open", shares: c?.shares ?? p.shares, sold: 0, proceeds: 0 });
  }

  const out: Row[] = [...legacy];
  for (const [asset, r] of rows) {
    const p = s.positions[asset];
    const openValue = p ? p.shares * (p.lastPrice ?? 0) : 0;
    r.payout = Math.round(r.shares * 100) / 100; // each winning share pays $1
    r.cashOut = r.proceeds + openValue;
    r.status = r.settled ? (r.settled === "won" ? "Won" : "Lost") : p ? (r.sold > 0 ? "Open (part sold)" : "Open") : "Sold";
    out.push(r);
  }
  const assetOf = new Map([...rows.entries()].map(([a, r]) => [r as Row, a]));
  for (const r of out) r.category = await categoryFor(assetOf.get(r) ?? "", r.title);
  writeFileSync(CAT_FILE, JSON.stringify(cache, null, 1));
  out.sort((a, b) => a.opened - b.opened);

  const q = (v: string) => `"${String(v).replace(/"/g, '""')}"`;
  const m = (n: number | null) => (n === null ? "" : n.toFixed(2));
  const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
  const lines = [["Date (UTC)", "Bet", "Pick", "Category", "Copied from", "Bought for ($)", "Payout if wins ($)", "Current cash out ($)", "P&L ($)", "Status"].map(q).join(",")];
  for (const r of out) lines.push([q(fmt(r.opened)), q(r.title), q(r.pick), q(r.category), q(r.trader), m(r.cost), m(r.payout), m(r.cashOut), m(r.cashOut - r.cost), q(r.status)].join(","));
  const tc = out.reduce((a, r) => a + r.cost, 0), tv = out.reduce((a, r) => a + r.cashOut, 0);
  const openValue = Object.values(s.positions).reduce((a, p) => a + p.shares * (p.lastPrice ?? 0), 0);
  const equity = s.cash + openValue;
  lines.push("");
  lines.push([q("TOTAL (all bets)"), "", "", "", "", m(tc), "", m(tv), m(tv - tc), ""].join(","));
  const fees = loadTrades().reduce((a, t) => a + (t.status === "FILLED" ? t.fee ?? 0 : 0), 0);
  lines.push([q("Fees paid (already in P&L)"), "", "", "", "", "", "", m(fees), "", ""].join(","));
  lines.push([q("Cash on hand"), "", "", "", "", "", "", m(s.cash), "", ""].join(","));
  lines.push([q("Account value"), "", "", "", "", m(s.startingCash), "", m(equity), m(equity - s.startingCash), q("P&L vs $" + s.startingCash + " start")].join(","));
  lines.push([q("Updated " + new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC · paper money only")].join(","));
  writeFileSync(join(DATA_DIR, "bets.csv"), lines.join("\n") + "\n");
  const n = (st: string) => out.filter((r) => r.status === st).length;
  return { rows: out.length, pnl: equity - s.startingCash, won: n("Won"), lost: n("Lost"), sold: n("Sold") };
}
