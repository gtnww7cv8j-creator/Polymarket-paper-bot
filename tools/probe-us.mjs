// One-off probe of Polymarket US event/market shapes. Writes probe/us2.json.
import { writeFileSync, mkdirSync } from "node:fs";
mkdirSync("probe", { recursive: true });
const G = "https://gateway.polymarket.us/v1";
const get = async (u) => { try { const r = await fetch(u, { signal: AbortSignal.timeout(15000) }); return { status: r.status, body: await r.text().then((t) => { try { return JSON.parse(t); } catch { return t.slice(0, 2000); } }) }; } catch (e) { return { error: String(e) }; } };
const out = {};
for (const s of ["nba-dal-gs-2026-12-22", "cbb-oak-mst-2026-12-22", "nba-dal-gsw-2026-12-22", "cfb-toledo-gas-2026-12-22"]) out["ev:" + s] = await get(`${G}/events/slug/${s}`);
for (const q of ["Juventus", "Arsenal", "Chiefs", "Counter-Strike", "Lakers"]) out["search:" + q] = await get(`${G}/search?query=${q}&limit=2`);
const evs = out["ev:cbb-oak-mst-2026-12-22"].body?.event?.markets ?? [];
for (const m of evs.slice(0, 3)) { out["settle:" + m.slug] = await get(`${G}/markets/${m.slug}/settlement`); out["bbo:" + m.slug] = await get(`${G}/markets/${m.slug}/bbo`); }
writeFileSync("probe/us2.json", JSON.stringify(out, null, 1));
