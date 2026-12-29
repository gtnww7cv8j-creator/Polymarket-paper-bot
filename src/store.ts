// Bot state and trade log, kept as JSON files under data/ (read by the dashboard).
import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.ts";
import type { Leader } from "./api.ts";

export const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "data");
export const STATE_FILE = join(DATA_DIR, "state.json");
export const TRADES_FILE = join(DATA_DIR, "trades.json");

export type Position = {
  asset: string; conditionId: string; title: string; slug: string; outcome: string;
  shares: number; cost: number; copiedFrom: string; openedAt: number; lastPrice: number | null; game?: string; crypto?: boolean; question?: string; coin?: string;
  usSlug?: string; usLong?: boolean; fees?: number; // Polymarket US market/side we hold, and fees paid so far
};
export type State = {
  mode: string; startingCash: number; cash: number; realizedPnl: number;
  followed: Leader[]; lastSeen: Record<string, number>; seenTx: string[];
  positions: Record<string, Position>; updatedAt: number; startedAt: number;
  bought?: string[]; // every market (conditionId) and outcome token we have ever bought this run: one buy per bet
};
export type LogEntry = {
  id: string; time: number; status: "FILLED" | "SKIPPED" | "FAILED" | "REDEEMED";
  side: "BUY" | "SELL" | "REDEEM"; trader: string; traderName: string;
  title: string; slug: string; outcome: string; asset: string;
  price: number | null; shares: number; usd: number; pnl: number | null; reason?: string; sourceTx?: string; fee?: number;
};

function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(readFileSync(file, "utf8")) as T; } catch { return fallback; }
}
function writeJson(file: string, value: unknown) {
  mkdirSync(DATA_DIR, { recursive: true });
  const tmp = file + ".tmp";
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, file);
}

export function freshState(): State {
  return { mode: config.mode, startingCash: config.startingCash, cash: config.startingCash, realizedPnl: 0,
    followed: [], lastSeen: {}, seenTx: [], positions: {}, updatedAt: Date.now(), startedAt: Date.now() };
}
export const loadState = (): State => (existsSync(STATE_FILE) ? readJson(STATE_FILE, freshState()) : freshState());
export const saveState = (s: State) => { s.updatedAt = Date.now(); s.seenTx = s.seenTx.slice(-5000); writeJson(STATE_FILE, s); };
export const loadTrades = (): LogEntry[] => readJson(TRADES_FILE, [] as LogEntry[]);
export function appendTrade(e: LogEntry) {
  const all = loadTrades(); all.push(e);
  // Keep every real trade, but only the latest 300 skipped ones so the file stays small.
  const skipped = all.filter((t) => t.status === "SKIPPED");
  const keep = new Set(skipped.slice(-300));
  writeJson(TRADES_FILE, all.filter((t) => t.status !== "SKIPPED" || keep.has(t)));
  const tag = e.status === "FILLED" || e.status === "REDEEMED" ? "✔" : e.status === "SKIPPED" ? "·" : "✖";
  console.log(`${new Date(e.time).toISOString()} ${tag} ${e.status} ${e.side} $${e.usd.toFixed(2)} ${e.outcome} @ ${e.price ?? "-"} | ${e.title}${e.reason ? " | " + e.reason : ""}`);
}
