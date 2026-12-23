// Writes data/REPORT.md: a plain summary of the paper account that GitHub shows nicely.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadState, loadTrades, DATA_DIR } from "./store.ts";

const s = loadState(), trades = loadTrades();
const usd = (n: number) => (n < 0 ? "-$" : "$") + Math.abs(n).toFixed(2);
const open = Object.values(s.positions);
const openValue = open.reduce((a, p) => a + p.shares * (p.lastPrice ?? 0), 0);
const equity = s.cash + openValue;
// Count per bet, the same way the bets list (bets.csv) does.
import { writeBetsCsv } from "./bets.ts";
const b = await writeBetsCsv();
const feesPaid = trades.reduce((a, t) => a + (t.status === "FILLED" ? t.fee ?? 0 : 0), 0);
const esc = (x: string) => String(x ?? "").replace(/\|/g, "\\|");

const lines = [
  `# Paper bot report`,
  ``,
  `_Updated ${new Date().toUTCString()} · paper money only · Polymarket US prices (order book walked for full size), P&L after fees_`,
  ``,
  `| Account value | Total P&L | Cash | Realized | Fees paid | Open bets | Won / lost / sold early |`,
  `|---|---|---|---|---|---|---|`,
  `| ${usd(equity)} | **${usd(equity - s.startingCash)}** | ${usd(s.cash)} | ${usd(s.realizedPnl)} | ${usd(feesPaid)} | ${open.length} | ${b.won} / ${b.lost} / ${b.sold} |`,
  ``,
  `## Open bets`,
  ``,
  `| Bet | Pick | Paid | Worth now | Copied from |`,
  `|---|---|---|---|---|`,
  ...open.sort((a, b) => b.cost - a.cost).map((p) =>
    `| ${esc(p.title)} | ${esc(p.outcome)} | ${usd(p.cost)} | ${usd(p.shares * (p.lastPrice ?? 0))} | ${esc(s.followed.find((l) => l.wallet === p.copiedFrom)?.name || p.copiedFrom.slice(0, 10))} |`),
  ``,
  `## Latest trades`,
  ``,
  `| Time (UTC) | What | Bet | Pick | $ | P&L | Note |`,
  `|---|---|---|---|---|---|---|`,
  ...trades.filter((t) => t.status !== "SKIPPED").slice(-40).reverse().map((t) =>
    `| ${new Date(t.time).toISOString().slice(5, 16).replace("T", " ")} | ${t.status === "REDEEMED" ? "SETTLED" : t.side} | ${esc(t.title)} | ${esc(t.outcome)} | ${usd(t.usd)} | ${t.pnl == null ? "" : usd(t.pnl)} | ${esc(t.reason ?? "")} |`),
  ``,
];
writeFileSync(join(DATA_DIR, "REPORT.md"), lines.join("\n"));
console.log(`Report: equity ${usd(equity)}, P&L ${usd(equity - s.startingCash)}`);

console.log(`bets.csv: ${b.rows} bets, P&L $${b.pnl.toFixed(2)}`);
