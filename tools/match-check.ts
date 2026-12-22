// One-off check: run the bot's Polymarket US matcher over the bets from the earlier manual check. Writes probe/match.txt.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { getMarketMeta } from "../src/api.ts";
import { findUsEvent, matchMarket, matchShipping } from "../src/us.ts";
const rows = JSON.parse(readFileSync("tools/us-check-rows.json", "utf8"));
const trades = JSON.parse(readFileSync("data/trades.json", "utf8")).filter((x: any) => x.side === "BUY" && x.status === "FILLED");
const lines: string[] = []; let yes = 0, agree = 0, n = 0;
for (const r of rows) {
  const t = trades.find((x: any) => x.title === r.title && x.outcome === r.pick);
  if (!t) { lines.push(`?? not in log | ${r.title}`); continue; }
  const gm = await fetch(`https://gamma-api.polymarket.com/markets?slug=${t.slug}`).then((x) => x.json()).catch(() => []);
  const gm2 = gm?.length ? gm : await fetch(`https://gamma-api.polymarket.com/markets?slug=${t.slug}&closed=true`).then((x) => x.json()).catch(() => []);
  const cid = gm2?.[0]?.conditionId;
  let res = "";
  try {
    const m = await getMarketMeta(cid);
    const ship = await matchShipping(m.question, t.outcome, m.end ? new Date(m.end).toISOString() : undefined);
    const ev = ship ? null : await findUsEvent(m.game, m.eventTitle, m.start);
    const pick = ship ?? (ev ? matchMarket(ev, { question: m.question, kind: m.kind, line: m.line, outcome: t.outcome, outcomes: m.outcomes }, true) : `no US game (intl ${m.game}, kind ${m.kind})`);
    res = typeof pick === "string" ? `NO  ${pick}` : `YES ${pick.label}`;
  } catch (e) { res = `ERR ${e}`; }
  n++; const ok = res.startsWith("YES"); if (ok) yes++; if (ok === (r.verdict === "Yes")) agree++;
  lines.push(`${r.verdict.padEnd(10)} | ${res} | ${r.title} | ${r.pick}`);
}
lines.unshift(`checked ${n}, matcher YES ${yes}, agrees with manual check on ${agree}`);
mkdirSync("probe", { recursive: true });
writeFileSync("probe/match.txt", lines.join("\n") + "\n");
