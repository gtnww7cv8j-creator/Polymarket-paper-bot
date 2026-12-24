// One-off probe: regular-site temperature events for the cities Polymarket US lists. Writes probe/weather2.json.
import { writeFileSync, mkdirSync } from "node:fs";
mkdirSync("probe", { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (u) => { await sleep(250); try { const r = await fetch(u, { signal: AbortSignal.timeout(15000) }); return r.ok ? await r.json() : null; } catch { return null; } };
const cities = ["nyc", "new-york-city", "chicago", "miami", "seattle", "atlanta", "los-angeles", "san-francisco", "philadelphia", "austin", "des-moines", "denver", "dallas", "houston", "boston", "washington-dc"];
const out = [];
for (const kind of ["highest", "lowest"]) for (const c of cities) for (const day of ["december-24", "december-25", "december-26"]) {
  const slug = `${kind}-temperature-in-${c}-on-${day}-2026`;
  const r = await get(`https://gamma-api.polymarket.com/events?slug=${slug}`);
  const e = Array.isArray(r) ? r[0] : null;
  if (!e) continue;
  out.push({ slug, title: e.title, resolutionSource: e.resolutionSource, desc: (e.description ?? "").slice(0, 1200), markets: (e.markets ?? []).map((m) => m.groupItemTitle || m.question) });
}
// recent weather buys copied by the bot (archived + current run)
writeFileSync("probe/weather2.json", JSON.stringify(out, null, 1));
console.log(out.length);
