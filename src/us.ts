// Polymarket US: find the same bet there and trade it at its real prices and fees (paper only).
// Public API, no key: https://gateway.polymarket.us/v1 (docs.polymarket.us/api-reference).
import { config } from "./config.ts";

const G = config.usApi;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let lastCall = 0;

// The gateway rate-limits bursts (HTTP 429), so space calls out and retry once.
async function usGet(path: string): Promise<any | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const wait = lastCall + config.usMinGapMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastCall = Date.now();
    const r = await fetch(G + path, { signal: AbortSignal.timeout(15000) });
    if (r.status === 404) return null;
    if (r.status === 429) { await sleep(2000 * (attempt + 1)); continue; }
    if (!r.ok) throw new Error(`Polymarket US ${path} -> HTTP ${r.status}`);
    return r.json();
  }
  throw new Error(`Polymarket US ${path} -> rate limited`);
}

export type UsMarket = { slug: string; sportsMarketType?: string; marketType?: string; line?: number; status?: string; closed?: boolean;
  question?: string; marketSides?: { description?: string; long?: boolean; team?: { name?: string; abbreviation?: string } | null }[] };
type UsEvent = { slug: string; title?: string; startTime?: string; teams?: { name?: string; abbreviation?: string }[]; markets?: UsMarket[] };

const eventCache = new Map<string, { at: number; ev: UsEvent | null }>();

// Same game on Polymarket US. Slugs usually match the international ones (league-team-team-date);
// when team codes differ (gsw vs gs) or the date is a day off, search by title and check league, teams and start time.
export async function findUsEvent(intlEventSlug: string, title: string, startIso?: string): Promise<UsEvent | null> {
  intlEventSlug = intlEventSlug.replace(/-more-markets$/, ""); // soccer side-markets live under "<game>-more-markets"
  // "Counter-Strike: Nice Try vs GLITCH (BO3) - Playoffs" -> "Nice Try vs GLITCH"
  title = title.replace(/^[^:]{2,30}:\s*/, "").replace(/\s*\(BO\d\).*$/i, "").replace(/\s+-\s+.*$/, "");
  const hit = eventCache.get(intlEventSlug);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.ev;
  let ev: UsEvent | null = (await usGet(`/events/slug/${intlEventSlug}`))?.event ?? null;
  // US sometimes dates a game a day earlier/later (local vs UTC date).
  const dm = intlEventSlug.match(/^(.*)-(\d{4}-\d{2}-\d{2})$/);
  for (const shift of [-1, 1]) {
    if (ev || !dm) break;
    const d = new Date(Date.parse(dm[2] + "T12:00:00Z") + shift * 864e5).toISOString().slice(0, 10);
    ev = (await usGet(`/events/slug/${dm[1]}-${d}`))?.event ?? null;
  }
  if (!ev && title) {
    const league = intlEventSlug.split("-")[0];
    const start = startIso ? Date.parse(startIso) : NaN;
    const words = title.replace(/\bvs\.?\b/gi, " ").replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w.length > 2);
    const res = await usGet(`/search?query=${encodeURIComponent(words.slice(0, 4).join(" "))}&limit=10`);
    const cands = ((res?.events ?? []) as UsEvent[]).filter((e) => e.slug?.split("-")[0] === league &&
      (isNaN(start) || !e.startTime || Math.abs(Date.parse(e.startTime) - start) < 36 * 3600e3));
    const sides = title.split(/\s+vs\.?\s+/i);
    ev = cands.find((e) => sides.length === 2 && sides.every((sd) => (e.teams ?? []).some((tm) => sameTeam(sd, tm)))) ?? null;
    if (ev) ev = (await usGet(`/events/slug/${ev.slug}`))?.event ?? ev;
  }
  eventCache.set(intlEventSlug, { at: Date.now(), ev });
  return ev;
}

const norm = (x = "") => x.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\b(fc|cf|sc|afc|the|university|univ)\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
// "Oakland Golden Grizzlies" vs {name:"Oakland"}; "Warriors" vs {name:"Golden State Warriors"}; "Mavericks" vs side "Mavericks".
export function sameTeam(intl: string, tm?: { name?: string; abbreviation?: string } | null, desc?: string): boolean {
  const a = norm(intl); if (!a) return false;
  for (const b of [norm(tm?.name), norm(desc)]) {
    if (!b || b === "yes" || b === "no") continue;
    if (a === b || (` ${a} `).includes(` ${b} `) || (` ${b} `).includes(` ${a} `)) return true;
  }
  return !!tm?.abbreviation && a === tm.abbreviation.toLowerCase();
}

const FULL_GAME = (t = "") => !/(first|second|third|fourth|half|quarter|period|inning|_set|map|team_total|player)/.test(t);
// Intl "1H O/U" / "1st Half Spread" bets match US first-half markets; everything else full game.
const periodOk = (q: string, t = "") => /\b(1H|1st Half|First Half)\b/i.test(q) ? /first_half/.test(t) && !/team_total|player/.test(t) : FULL_GAME(t);

export type UsPick = { slug: string; long: boolean; label: string };
export type IntlMarket = { question: string; kind: string; line?: number; outcome: string; outcomes: string[] };

// Find the US market and side that is the same bet as our international pick, or say why not.
export function matchMarket(ev: UsEvent, m0: IntlMarket, includeClosed = false): UsPick | string {
  // Gamma kinds like "first_half_totals" / "first_half_spreads" use the same matching as totals/spreads.
  const m = { ...m0, kind: /totals$/.test(m0.kind) && !/team|both/.test(m0.kind) ? "totals" : /spreads$/.test(m0.kind) ? "spreads" : m0.kind };
  const mk = (ev.markets ?? []).filter((x) => includeClosed || (!x.closed && x.status !== "MARKET_STATUS_RESOLVED"));
  const sideOf = (x: UsMarket, f: (sd: NonNullable<UsMarket["marketSides"]>[number]) => boolean) => x.marketSides?.find(f);
  if (m.kind === "moneyline") {
    const yesNo = m.outcomes.length === 2 && /^yes$/i.test(m.outcomes[0]);
    if (yesNo) { // soccer-style "Will X win?" / "draw?" (3-way)
      const isDraw = /draw/i.test(m.question);
      const team = m.question.match(/^Will (.+?) win/i)?.[1] ?? "";
      const x = mk.find((x) => x.marketType === "drawable_outcome" && FULL_GAME(x.sportsMarketType) &&
        (isDraw ? /draw|tie/.test(x.slug) : sameTeam(team, x.marketSides?.[0]?.team)));
      return x ? { slug: x.slug, long: /^yes$/i.test(m.outcome), label: x.slug } : "no matching winner market on Polymarket US";
    }
    const x = mk.find((x) => x.marketType === "moneyline" && FULL_GAME(x.sportsMarketType));
    const sd = x && sideOf(x, (sd) => sameTeam(m.outcome, sd.team, sd.description));
    return x && sd ? { slug: x.slug, long: !!sd.long, label: `${x.slug} ${sd.description}` } : "no matching winner market on Polymarket US";
  }
  if (m.kind === "child_moneyline") { // esports "Map 1 Winner" / "Game 2 Winner": US has a Yes/No market for one team
    const n = m.question.match(/(Map|Game)\s*(\d+)\s*Winner/i);
    if (!n) return "this kind of esports bet isn't matched to Polymarket US";
    const x = mk.find((x) => new RegExp(`esports_(map|game)_winner_${n[2]}$`).test(x.sportsMarketType ?? ""));
    const team = x?.marketSides?.[0]?.team;
    if (!x || !team) return `no ${n[1]} ${n[2]} winner market on Polymarket US`;
    const ours = sameTeam(m.outcome, team);
    const other = m.outcomes.find((o) => o !== m.outcome) ?? "";
    if (!ours && !sameTeam(other, team)) return `${n[1]} ${n[2]} market on Polymarket US is for a different team`;
    return { slug: x.slug, long: ours, label: `${x.slug} ${ours ? "Yes" : "No"} (${team.name})` };
  }
  if (m.kind === "spreads") {
    const fav = m.question.match(/Spread:\s*(.+?)\s*\(([-+]?[\d.]+)\)/i);
    if (!fav) return "could not read the spread";
    const line = Math.abs(Number(fav[2]));
    for (const x of mk.filter((x) => x.marketType === "spreads" && periodOk(m.question, x.sportsMarketType) && Math.abs(Number(x.line)) === line)) {
      const favSide = sideOf(x, (sd) => (sd.description ?? "").trim().startsWith("-"));
      if (!favSide || !sameTeam(fav[1], favSide.team)) continue;
      const sd = sideOf(x, (sd) => sameTeam(m.outcome, sd.team));
      if (sd) return { slug: x.slug, long: !!sd.long, label: `${x.slug} ${sd.description} ${sd.team?.name ?? ""}` };
    }
    return `no ${fav[1]} ${fav[2]} spread on Polymarket US`;
  }
  if (m.kind === "totals") {
    const x = mk.find((x) => x.marketType === "totals" && periodOk(m.question, x.sportsMarketType) && Number(x.line) === Number(m.line));
    const sd = x && sideOf(x, (sd) => norm(sd.description) === norm(m.outcome));
    return x && sd ? { slug: x.slug, long: !!sd.long, label: `${x.slug} ${sd.description}` } : `no ${m.line} total on Polymarket US`;
  }
  return "this kind of bet isn't matched to Polymarket US";
}

// Shipping-traffic bets ("Will 1600+ ships transit the Malacca Strait week of December 14?") are listed on
// Polymarket US as stsc-<strait>-week|highw-<week end date>-ge<N>.
const STRAITS: [RegExp, string][] = [[/malacca/i, "malacca"], [/hormuz/i, "hormuz"], [/bab el-mandeb/i, "bab-el-mandeb"]];
export async function matchShipping(question: string, outcome: string, endIso?: string): Promise<UsPick | string | null> {
  const strait = STRAITS.find(([re]) => re.test(question))?.[1];
  const n = question.match(/(\d[\d,]*)\+\s*ships/i)?.[1]?.replace(/,/g, "");
  const wk = question.match(/week of (\w+ \d{1,2})/i)?.[1];
  if (!strait || !n || !wk || !/^(yes|no)$/i.test(outcome)) return null;
  const year = endIso ? new Date(endIso).getUTCFullYear() : new Date().getUTCFullYear();
  const start = Date.parse(`${wk}, ${year} 12:00 UTC`);
  if (isNaN(start)) return null;
  const end = new Date(start + 6 * 864e5).toISOString().slice(0, 10);
  const kind = /on any day|peak/i.test(question) ? "highw" : "week";
  const slug = `stsc-${strait}-${kind}-${end}-ge${n}`;
  const mk = (await usGet(`/market/slug/${slug}`))?.market;
  if (!mk) return `no ${strait} ${n}+ market for that week on Polymarket US`;
  return { slug, long: /^yes$/i.test(outcome), label: slug };
}

// Daily temperature bets. Polymarket US lists some US cities as tc-temp-<code>high|low-<date>-<range>, settled on
// the NWS daily climate report; the regular site settles on hourly METAR readings. We only match when it's the
// same airport station, same day and exactly the same range (we then hold and settle the real US contract).
const TEMP_CITY: Record<string, string> = { "atlanta": "atl", "san francisco": "sfo", "los angeles": "lax", "miami": "mia", "seattle": "sea",
  "austin": "aus", "nyc": "nyc", "new york city": "nyc", "new york": "nyc", "chicago": "mdw", "philadelphia": "phl", "des moines": "dsm" };
export async function matchWeather(question: string, outcome: string, intlSource: string, endIso?: string): Promise<UsPick | string | null> {
  const m = question.match(/^Will the (highest|lowest) temperature in (.+?) be (?:between (\d+)°F and (\d+)°F|(\d+)°F or below|(\d+)°F or higher) on (\w+ \d{1,2})\?/i);
  if (!m || !/^(yes|no)$/i.test(outcome)) return null;
  const code = TEMP_CITY[m[2].toLowerCase()];
  if (!code) return `no ${m[2]} temperature market on Polymarket US`;
  const year = endIso ? new Date(endIso).getUTCFullYear() : new Date().getUTCFullYear();
  const day = Date.parse(`${m[7]}, ${year} 12:00 UTC`);
  if (isNaN(day)) return null;
  const range = m[3] ? `gte${m[3]}lt${m[4]}f` : m[5] ? `lt${Number(m[5]) + 1}f` : `gte${m[6]}f`;
  const slug = `tc-temp-${code}${m[1].toLowerCase() === "highest" ? "high" : "low"}-${new Date(day).toISOString().slice(0, 10)}-${range}`;
  const mk = (await usGet(`/market/slug/${slug}`))?.market;
  if (!mk) return `Polymarket US has no ${m[2]} market with that exact range`;
  const usStation = String(mk.description ?? "").match(/\((K[A-Z]{3})\)/)?.[1];
  const inStation = intlSource.match(/(?:ids=|\/)(K[A-Z]{3})\b/)?.[1];
  if (!usStation || !inStation || usStation !== inStation) return `different weather station (${inStation ?? "?"} vs ${usStation ?? "?"} on Polymarket US)`;
  return { slug, long: /^yes$/i.test(outcome), label: `${slug} (${usStation})` };
}

// Prices for one side. The book is quoted for the "long" side; the other side is its mirror (1 - price).
export async function usQuote(slug: string, long: boolean): Promise<{ buy: number | null; sell: number | null; state?: string }> {
  const d = (await usGet(`/markets/${slug}/bbo`))?.marketData;
  if (!d) return { buy: null, sell: null };
  const ask = Number(d.bestAsk?.value), bid = Number(d.bestBid?.value);
  const okA = Number.isFinite(ask) && ask > 0, okB = Number.isFinite(bid) && bid > 0;
  const r = (n: number) => Math.round(n * 1e4) / 1e4;
  return long
    ? { buy: okA ? ask : null, sell: okB ? bid : null, state: d.state }
    : { buy: okB ? r(1 - bid) : null, sell: okA ? r(1 - ask) : null, state: d.state };
}

// A real taker order walks the order book: the bet fills level by level until it's done or the book runs out.
// The book is quoted for the long side. Buying the short side = selling long into the bids at (1 - bid);
// selling short = buying long from the offers at (1 - offer) (docs.polymarket.us orders data model).
export type UsFill = { contracts: number; notional: number; avgPx: number; fee: number; levels: number; partial: boolean };
const minQtyCache = new Map<string, number>();
async function minQty(slug: string): Promise<number> {
  if (!minQtyCache.has(slug)) {
    const m = (await usGet(`/market/slug/${slug}`))?.market;
    minQtyCache.set(slug, Number(m?.minimumTradeQty) > 0 ? Number(m.minimumTradeQty) : 0.01);
  }
  return minQtyCache.get(slug)!;
}
async function levelsFor(slug: string, long: boolean, side: "buy" | "sell"): Promise<{ px: number; qty: number }[] | null> {
  const d = (await usGet(`/markets/${slug}/book`))?.marketData;
  if (!d) return null;
  const parse = (xs: any[]) => (xs ?? []).map((l) => ({ px: Number(l.px?.value), qty: Number(l.qty) })).filter((l) => l.px > 0 && l.px < 1 && l.qty > 0);
  const offers = parse(d.offers ?? d.asks).sort((a, b) => a.px - b.px), bids = parse(d.bids).sort((a, b) => b.px - a.px);
  const flip = (xs: { px: number; qty: number }[]) => xs.map((l) => ({ px: Math.round((1 - l.px) * 1e4) / 1e4, qty: l.qty }));
  if (side === "buy") return long ? offers : flip(bids);
  return long ? bids : flip(offers);
}
const exactFee = (q: number, p: number) => config.usTakerTheta * q * p * (1 - p);
const floor2 = (n: number) => Math.floor(n * 100 + 1e-9) / 100; // contracts trade in hundredths

// Buy with a fixed budget (fee included), or sell a number of contracts. null = no book / nothing fillable.
export async function usFill(slug: string, long: boolean, side: "buy" | "sell", amount: { usd?: number; contracts?: number }, when = Date.now()): Promise<UsFill | null> {
  const lv = await levelsFor(slug, long, side);
  if (!lv || !lv.length) return null;
  const rebate = when < Date.parse(config.usRebateUntil) ? config.usRebatePct : 0;
  const walk = (wantQty: number) => {
    let q = 0, notional = 0, exact = 0, used = 0;
    for (const l of lv) {
      if (q >= wantQty - 1e-9) break;
      const take = Math.min(l.qty, wantQty - q);
      q += take; notional += take * l.px; exact += exactFee(take, l.px); used++;
    }
    return { q, notional, fee: bankers(exact * (1 - rebate)), used };
  };
  let want: number;
  if (side === "sell") want = floor2(amount.contracts ?? 0);
  else {
    // Largest contract count whose cost plus fee fits the budget.
    const budget = amount.usd ?? 0;
    let lo = 0, hi = floor2(budget / lv[0].px) + 0.01;
    for (let i = 0; i < 40; i++) { const mid = floor2((lo + hi) / 2); const w = walk(mid); if (w.notional + w.fee <= budget + 1e-9 && w.q >= mid - 1e-9) lo = mid; else hi = mid; if (hi - lo <= 0.011) break; }
    want = lo;
  }
  const w = walk(want);
  const contracts = floor2(w.q);
  if (contracts < (await minQty(slug))) return null;
  const f = walk(contracts);
  return { contracts, notional: Math.round(f.notional * 1e4) / 1e4, avgPx: Math.round((f.notional / contracts) * 1e4) / 1e4, fee: f.fee, levels: f.used, partial: contracts < want - 1e-9 };
}
function bankers(x: number): number {
  const c = x * 100, f = Math.floor(c), diff = c - f;
  return (Math.abs(diff - 0.5) < 1e-9 ? (f % 2 === 0 ? f : f + 1) : Math.round(c)) / 100;
}

// Settled value of one share of our side (1 or 0), or null if not settled yet.
export async function usSettlement(slug: string, long: boolean): Promise<number | null> {
  const d = await usGet(`/markets/${slug}/settlement`);
  const v = Number(d?.settlement);
  if (!d || !Number.isFinite(v)) return null;
  return long ? v : Math.round((1 - v) * 1e4) / 1e4;
}

// Taker fee per fill (docs.polymarket.us/fees): 0.0695 x contracts x p x (1-p), banker's rounding to the cent.
// API taker fees get a 70% rebate only through Dec 31 2026 (11:59 PM ET); after that, full fee.
export function usFee(contracts: number, price: number, when = Date.now()): number {
  const rebate = when < Date.parse(config.usRebateUntil) ? config.usRebatePct : 0;
  const exact = config.usTakerTheta * contracts * price * (1 - price) * (1 - rebate);
  const c = exact * 100, f = Math.floor(c), diff = c - f;
  const cents = Math.abs(diff - 0.5) < 1e-9 ? (f % 2 === 0 ? f : f + 1) : Math.round(c);
  return cents / 100;
}
