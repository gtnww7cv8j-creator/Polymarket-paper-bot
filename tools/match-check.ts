// One-off check: which recent weather buys would match a Polymarket US temperature market? Writes probe/weather-match.txt.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { matchWeather } from "../src/us.ts";
const files = ["data/archive/run2-dec19-23/trades.json", "data/trades.json"].filter(existsSync);
const buys = files.flatMap((f) => JSON.parse(readFileSync(f, "utf8"))).filter((x: any) => x.side === "BUY" && /temperature/i.test(x.title));
const seen = new Set<string>(); const lines: string[] = []; let n = 0, yes = 0;
for (const t of buys) {
  const k = t.title + t.outcome; if (seen.has(k)) continue; seen.add(k);
  const g = await fetch(`https://gamma-api.polymarket.com/markets?slug=${t.slug}&closed=true`).then((r) => r.json()).catch(() => []);
  const g2 = g?.length ? g : await fetch(`https://gamma-api.polymarket.com/markets?slug=${t.slug}`).then((r) => r.json()).catch(() => []);
  const m = g2?.[0] ?? {};
  const src = m.resolutionSource || m.events?.[0]?.resolutionSource || "";
  const r = await matchWeather(m.question ?? t.title, t.outcome, src, m.endDate);
  n++; if (r && typeof r !== "string") yes++;
  lines.push(`${t.status} | ${r === null ? "not a °F range bet" : typeof r === "string" ? "NO: " + r : "YES: " + r.label} | ${t.title} | ${t.outcome}`);
}
lines.unshift(`weather buys checked ${n}, would match ${yes}`);
mkdirSync("probe", { recursive: true });
writeFileSync("probe/weather-match.txt", lines.join("\n") + "\n");
