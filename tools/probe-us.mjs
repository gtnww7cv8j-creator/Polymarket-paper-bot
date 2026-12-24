// One-off probe: weather markets on Polymarket US vs the regular site. Writes probe/weather.json.
import { writeFileSync, mkdirSync } from "node:fs";
mkdirSync("probe", { recursive: true });
const G = "https://gateway.polymarket.us/v1";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (u) => { await sleep(400); try { const r = await fetch(u, { signal: AbortSignal.timeout(15000) }); return r.ok ? await r.json() : { status: r.status }; } catch (e) { return { error: String(e) }; } };
const out = { us: [], intl: [] };
const seen = new Set();
for (const q of ["Highest temperature", "Lowest temperature", "temperature today", "high temperature", "weather"]) {
  for (let page = 1; page <= 3; page++) {
    const r = await get(`${G}/search?query=${encodeURIComponent(q)}&limit=50&page=${page}`);
    for (const e of r.events ?? []) {
      if (seen.has(e.slug) || !/temp|weather|rain|snow/i.test(e.slug + e.title)) continue; seen.add(e.slug);
      out.us.push({ slug: e.slug, title: e.title, series: e.seriesSlug, start: e.startTime, end: e.endDate, desc: (e.description ?? "").slice(0, 600),
        markets: (e.markets ?? []).map((m) => ({ slug: m.slug, q: m.question, desc: (m.description ?? "").slice(0, 900), status: m.status })) });
    }
  }
}
// regular site: recent temperature events via Gamma
for (const tag of ["temperature", "weather"]) {
  const r = await get(`https://gamma-api.polymarket.com/events?tag_slug=${tag}&closed=false&limit=100`);
  for (const e of Array.isArray(r) ? r : []) {
    if (seen.has(e.slug)) continue; seen.add(e.slug);
    out.intl.push({ slug: e.slug, title: e.title, end: e.endDate, desc: (e.description ?? "").slice(0, 900), resolutionSource: e.resolutionSource,
      markets: (e.markets ?? []).map((m) => ({ q: m.question, slug: m.slug, group: m.groupItemTitle })) });
  }
}
writeFileSync("probe/weather.json", JSON.stringify(out, null, 1));
console.log("us", out.us.length, "intl", out.intl.length);
