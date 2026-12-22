// One-off probe: esports / shipping / NFL shapes on Polymarket US. Writes probe/us3.json (trimmed).
import { writeFileSync, mkdirSync } from "node:fs";
mkdirSync("probe", { recursive: true });
const G = "https://gateway.polymarket.us/v1";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (u) => { await sleep(400); try { const r = await fetch(u, { signal: AbortSignal.timeout(15000) }); return { status: r.status, body: await r.json().catch(() => null) }; } catch (e) { return { error: String(e) }; } };
const slim = (e) => e && ({ slug: e.slug, title: e.title, startTime: e.startTime, seriesSlug: e.seriesSlug, closed: e.closed, teams: (e.teams ?? []).map((t) => [t.name, t.abbreviation]),
  markets: (e.markets ?? []).slice(0, 40).map((m) => [m.slug, m.question, m.marketType, m.sportsMarketType, m.line, m.status, (m.marketSides ?? []).map((s) => [s.description, s.long, s.team?.name])]) });
const out = {};
for (const s of ["cs2-voit-psna-2026-12-22", "dota2-mnsp-4p-2026-12-22", "cs2-nicetr-glt-2026-12-22", "dota2-yes-spirit1-2026-12-22", "nfl-ne-kc-2026-12-21", "nfl-ne-kc-2026-12-22", "nba-ind-lal-2026-12-21", "cbb-txs-rice-2026-12-22"]) { const r = await get(`${G}/events/slug/${s}`); out["ev:" + s] = r.status === 200 ? slim(r.body.event) : r.status; }
for (const q of ["Malacca", "Hormuz", "Bab el-Mandeb", "Dune Rotten Tomatoes", "Patriots Chiefs", "Spirit Academy", "GLITCH"]) { const r = await get(`${G}/search?query=${encodeURIComponent(q)}&limit=4`); out["search:" + q] = (r.body?.events ?? []).map(slim); }
writeFileSync("probe/us3.json", JSON.stringify(out, null, 1));
