// Thin wrappers over Polymarket's public, read-only APIs (no keys needed).
import { config } from "./config.ts";

export type Leader = { wallet: string; name: string; pnl: number; volume: number; rank: number };
export type Trade = {
  wallet: string; timestamp: number; txHash: string; conditionId: string; asset: string;
  side: "BUY" | "SELL"; size: number; usdcSize: number; price: number;
  title: string; slug: string; outcome: string;
};

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { accept: "application/json", "user-agent": "polymarket-paper-bot/0.1" } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return res.json();
}

// Data API v2 wraps rows in { data: [...] }; Gamma returns bare arrays.
const rows = (j: any): any[] => (Array.isArray(j) ? j : Array.isArray(j?.data) ? j.data : []);
const pick = (o: any, ...keys: string[]) => { for (const k of keys) if (o?.[k] !== undefined && o[k] !== null) return o[k]; return undefined; };

export async function getLeaders(limit = 50): Promise<Leader[]> {
  const url = `${config.dataApi}/v2/leaderboard?category=overall&time_period=${config.leaderboardPeriod.toLowerCase()}&sort_by=PNL&limit=${limit}`;
  return rows(await getJson(url)).map((r, i) => ({
    wallet: String(pick(r, "user_id", "proxy_wallet", "proxyWallet", "wallet") ?? "").toLowerCase(),
    name: String(pick(r, "user_name", "userName", "name", "pseudonym") ?? ""),
    pnl: Number(pick(r, "pnl", "profit") ?? 0),
    volume: Number(pick(r, "volume", "vol") ?? 0), // v2: shares traded
    rank: Number(pick(r, "rank") ?? i + 1),
  })).filter((l) => l.wallet);
}

export async function getTrades(wallet: string, limit = 50): Promise<Trade[]> {
  const url = `${config.dataApi}/v2/activity?user=${wallet}&type=TRADE&limit=${limit}`;
  return rows(await getJson(url)).map((r) => ({
    wallet,
    timestamp: Number(pick(r, "timestamp") ?? 0),
    txHash: String(pick(r, "transactionHash", "transaction_hash") ?? ""),
    conditionId: String(pick(r, "conditionId", "condition_id") ?? ""),
    asset: String(pick(r, "token_id", "asset", "tokenId") ?? ""),
    side: String(pick(r, "side") ?? "").toUpperCase() as "BUY" | "SELL",
    size: Number(pick(r, "size") ?? 0),
    usdcSize: Number(pick(r, "usdcSize", "usdc_size") ?? 0),
    price: Number(pick(r, "price") ?? 0),
    title: String(pick(r, "title") ?? ""),
    slug: String(pick(r, "slug", "event_slug") ?? ""),
    outcome: String(pick(r, "outcome") ?? ""),
  })).filter((t) => t.asset && (t.side === "BUY" || t.side === "SELL"));
}

// How many shares of `asset` the trader still holds (used to size proportional sells).
export async function getTraderPositionSize(wallet: string, conditionId: string, asset: string): Promise<number | null> {
  try {
    const j = await getJson(`${config.dataApi}/v2/positions?user=${wallet}&condition=${conditionId}`);
    const p = rows(j).find((r) => String(pick(r, "token_id", "asset")) === asset);
    return p ? Number(pick(p, "current_size", "size") ?? 0) : 0;
  } catch { return null; }
}

// Cheapest price someone is selling at right now (what a real buy would pay). null if no sellers.
export async function getBestAsk(asset: string): Promise<number | null> {
  try {
    const j = await getJson(`${config.clobApi}/book?token_id=${asset}`);
    const asks = (j?.asks ?? []).map((a: any) => Number(a.price)).filter((x: number) => Number.isFinite(x) && x > 0);
    return asks.length ? Math.min(...asks) : null;
  } catch { return null; }
}

export async function getMidpoint(asset: string): Promise<number | null> {
  try {
    const j = await getJson(`${config.clobApi}/midpoint?token_id=${asset}`);
    const m = Number(j?.mid);
    return Number.isFinite(m) && m > 0 ? m : null;
  } catch { return null; }
}

type Meta = { end: number | null; game: string; kind: string; question: string; line?: number; outcomes: string[]; eventTitle: string; start?: string; source: string };
const metaCache = new Map<string, Meta>();
// When the market settles (ms since epoch) and which game/event it belongs to. The spread, total
// and winner markets of one game share the same event, so caps can be applied per game.
export async function getMarketMeta(conditionId: string): Promise<Meta> {
  if (!metaCache.has(conditionId)) {
    const m = rows(await getJson(`${config.gammaApi}/markets?condition_ids=${conditionId}`))[0]
      ?? rows(await getJson(`${config.gammaApi}/markets?condition_ids=${conditionId}&closed=true`))[0];
    const ev = (m?.events ?? [])[0];
    const outs = (() => { try { return (typeof m?.outcomes === "string" ? JSON.parse(m.outcomes) : m?.outcomes ?? []).map(String); } catch { return []; } })();
    metaCache.set(conditionId, { end: m?.endDate ? Date.parse(m.endDate) : null, game: String(ev?.slug ?? ev?.id ?? conditionId), kind: String(m?.sportsMarketType ?? ""),
      question: String(m?.question ?? ""), line: m?.line == null ? undefined : Number(m.line), outcomes: outs, eventTitle: String(ev?.title ?? ""), start: m?.gameStartTime ?? ev?.startTime, source: String(m?.resolutionSource || ev?.resolutionSource || "") });
  }
  return metaCache.get(conditionId)!;
}
export const getEndDate = async (conditionId: string) => (await getMarketMeta(conditionId)).end;

// Resolution info: is the market closed, and what is this outcome token worth (0..1)?
export async function getResolution(conditionId: string, asset: string): Promise<{ closed: boolean; value: number | null }> {
  try {
    const j = await getJson(`${config.gammaApi}/markets?condition_ids=${conditionId}`);
    // Gamma hides closed markets unless asked, so fall back to closed=true.
    const m = rows(j)[0] ?? rows(await getJson(`${config.gammaApi}/markets?condition_ids=${conditionId}&closed=true`))[0];
    if (!m) return { closed: false, value: null };
    const parse = (v: any) => (typeof v === "string" ? JSON.parse(v) : v) ?? [];
    const tokens: string[] = parse(m.clobTokenIds).map(String);
    const prices: number[] = parse(m.outcomePrices).map(Number);
    const i = tokens.indexOf(asset);
    return { closed: Boolean(m.closed), value: i >= 0 && Number.isFinite(prices[i]) ? prices[i] : null };
  } catch { return { closed: false, value: null }; }
}
