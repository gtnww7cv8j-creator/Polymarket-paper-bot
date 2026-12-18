// Local dashboard: shows paper P&L, win rate and the trade log, and starts/stops the bot.
// Separate from the bot itself, as in the tutorial. Open http://localhost:3000
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, openSync, unlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadState, loadTrades, DATA_DIR } from "../src/store.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PID_FILE = join(DATA_DIR, "bot.pid");
const LOG_FILE = join(DATA_DIR, "bot.log");
const PORT = Number(process.env.PORT ?? 3000);

function botPid(): number | null {
  if (!existsSync(PID_FILE)) return null;
  const pid = Number(readFileSync(PID_FILE, "utf8"));
  try { process.kill(pid, 0); return pid; } catch { try { unlinkSync(PID_FILE); } catch {} return null; }
}
function startBot() {
  if (botPid()) return;
  const out = openSync(LOG_FILE, "a");
  const child = spawn(process.execPath, [join(ROOT, "src", "bot.ts")], { cwd: ROOT, detached: true, stdio: ["ignore", out, out], env: process.env });
  child.unref();
  writeFileSync(PID_FILE, String(child.pid));
}
function stopBot() {
  const pid = botPid();
  if (!pid) return;
  try { process.kill(pid, "SIGTERM"); } catch {}
  setTimeout(() => { try { process.kill(pid, "SIGKILL"); } catch {} }, 5000);
  try { unlinkSync(PID_FILE); } catch {}
}

function stats() {
  const s = loadState(), trades = loadTrades();
  const open = Object.values(s.positions);
  const openValue = open.reduce((a, p) => a + p.shares * (p.lastPrice ?? 0), 0);
  const openCost = open.reduce((a, p) => a + p.cost, 0);
  const closed = trades.filter((t) => t.pnl !== null && (t.status === "FILLED" || t.status === "REDEEMED"));
  const winners = closed.filter((t) => (t.pnl ?? 0) > 0).length, losers = closed.filter((t) => (t.pnl ?? 0) < 0).length;
  const equity = s.cash + openValue;
  return {
    running: botPid() !== null, mode: s.mode, startingCash: s.startingCash, cash: s.cash, equity,
    totalPnl: equity - s.startingCash, realizedPnl: s.realizedPnl, unrealizedPnl: openValue - openCost,
    winRate: winners + losers ? winners / (winners + losers) : null, winners, losers,
    counts: { filled: trades.filter((t) => t.status === "FILLED").length, skipped: trades.filter((t) => t.status === "SKIPPED").length,
      failed: trades.filter((t) => t.status === "FAILED").length, redeemed: trades.filter((t) => t.status === "REDEEMED").length },
    followed: s.followed, positions: open, trades: trades.slice(-200).reverse(), updatedAt: s.updatedAt,
    log: existsSync(LOG_FILE) ? readFileSync(LOG_FILE, "utf8").split("\n").slice(-40).join("\n") : "",
  };
}

const HTML = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "index.html"), "utf8");

createServer((req, res) => {
  const send = (code: number, body: unknown, type = "application/json") => {
    res.writeHead(code, { "content-type": type }); res.end(typeof body === "string" ? body : JSON.stringify(body));
  };
  try {
    if (req.url === "/" ) return send(200, HTML, "text/html; charset=utf-8");
    if (req.url === "/api/stats") return send(200, stats());
    if (req.url === "/api/start" && req.method === "POST") { startBot(); return send(200, { ok: true }); }
    if (req.url === "/api/stop" && req.method === "POST") { stopBot(); return send(200, { ok: true }); }
    send(404, { error: "not found" });
  } catch (err) { send(500, { error: String(err) }); }
}).listen(PORT, "127.0.0.1", () => console.log(`Dashboard on http://localhost:${PORT}`));
