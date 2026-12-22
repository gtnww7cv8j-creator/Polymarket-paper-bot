// One-off check: which of our past bets would the matcher find on Polymarket US? Writes probe/match.txt.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { getMarketMeta } from "../src/api.ts";
import { findUsEvent, matchMarket, usQuote } from "../src/us.ts";
const trades = JSON.parse(readFileSync("data/trades.json", "utf8"));
const seen = new Set<string>(); const lines: string[] = [];
for (const t of trades.filter((x: any) => x.status === "FILLED" && x.side === "BUY").reverse()) {
  const gm = await fetch(`https://gamma-api.polymarket.com/markets?slug=${t.slug}`).then(r => r.json()).catch(() => []);
  const gm2 = gm?.length ? gm : await fetch(`https://gamma-api.polymarket.com/markets?slug=${t.slug}&closed=true`).then(r => r.json()).catch(() => []);
  const cid = gm2?.[0]?.conditionId;
  if (!cid || seen.has(cid + t.outcome)) continue; seen.add(cid + t.outcome);
  try {
    const m = await getMarketMeta(cid);
    const ev = await findUsEvent(m.game, m.eventTitle, m.start);
    const pick = ev ? matchMarket(ev, { question: m.question, kind: m.kind, line: m.line, outcome: t.outcome, outcomes: m.outcomes }) : "no US game";
    let px = "";
    if (typeof pick !== "string") { const q = await usQuote(pick.slug, pick.long); px = `buy ${q.buy} sell ${q.sell} ${q.state ?? ""}`; }
    lines.push([new Date(t.time).toISOString().slice(5, 16), t.title, t.outcome, m.kind || "-", m.game, ev?.slug ?? "-", typeof pick === "string" ? "NO: " + pick : "YES: " + pick.label, px].join(" | "));
  } catch (e) { lines.push(`${t.title} | ERROR ${e}`); }
  if (lines.length >= 60) break;
}
mkdirSync("probe", { recursive: true });
writeFileSync("probe/match.txt", lines.join("\n") + "\n");
console.log(lines.length);
