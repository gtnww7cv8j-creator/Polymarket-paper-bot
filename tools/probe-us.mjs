// One-off probe: what Polymarket US data looks like next to our international bets. Writes probe/*.json.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
mkdirSync("probe", { recursive: true });
const G = "https://gateway.polymarket.us/v1";
const get = async (u) => { try { const r = await fetch(u, { signal: AbortSignal.timeout(15000) }); return { status: r.status, body: await r.text().then((t) => { try { return JSON.parse(t); } catch { return t.slice(0, 2000); } }) }; } catch (e) { return { error: String(e) }; } };
const out = {};
out.events = await get(`${G}/events?limit=3&active=true&closed=false`);
out.eventsSports = await get(`${G}/events?limit=3&active=true&closed=false&categories=sports`);
out.searchLakers = await get(`${G}/search?query=Lakers&limit=2`);
const s = JSON.parse(readFileSync("data/state.json", "utf8"));
const conds = [...new Set(Object.values(s.positions).map((p) => p.conditionId))].slice(0, 12);
out.ours = [];
for (const c of conds) {
  let g = await get(`https://gamma-api.polymarket.com/markets?condition_ids=${c}`); if (!g.body?.length) g = await get(`https://gamma-api.polymarket.com/markets?condition_ids=${c}&closed=true`);
  const m = Array.isArray(g.body) ? g.body[0] : null;
  if (!m) { out.ours.push({ c, g }); continue; }
  const pick = Object.values(s.positions).find((p) => p.conditionId === c);
  const row = { ours: { title: pick.title, outcome: pick.outcome }, gamma: { question: m.question, slug: m.slug, event: m.events?.[0]?.slug, eventTitle: m.events?.[0]?.title, series: m.events?.[0]?.seriesSlug, type: m.sportsMarketType, line: m.line, outcomes: m.outcomes, start: m.gameStartTime, end: m.endDate } };
  const q = (m.events?.[0]?.title || m.question).replace(/[^\w\s.]/g, " ").split(/\s+/).filter((w) => w.length > 2).slice(0, 4).join(" ");
  row.usSearch = await get(`${G}/search?query=${encodeURIComponent(q)}&limit=3`);
  out.ours.push(row);
}
// detail for one US market
const ev = out.searchLakers.body?.events?.[0] ?? out.events.body?.events?.[0];
const ms = ev?.markets?.[0]?.slug;
if (ms) {
  out.marketBySlug = await get(`${G}/market/slug/${ms}`);
  out.bbo = await get(`${G}/markets/${ms}/bbo`);
  out.book = await get(`${G}/markets/${ms}/book`);
  out.settlement = await get(`${G}/markets/${ms}/settlement`);
}
writeFileSync("probe/us.json", JSON.stringify(out, null, 1));
console.log("probe done", JSON.stringify(out).length);
