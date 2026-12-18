// Browser port of polymarket-bot/src/bot.ts (same rules), paper money only.
if (window.PB && window.PB.timer) clearInterval(window.PB.timer);
window.PB = (() => {
  const C = { maxDays: 14, top: 20, base: 5, minStake: 1, maxStake: 25, maxPct: 0.1, start: 100, pollMs: 30000, maxAge: 600, minP: 0.02, maxP: 0.98 };
  const D = "https://data-api.polymarket.com", CL = "https://clob.polymarket.com", G = "https://gamma-api.polymarket.com";
  const S = window.PB?.S ?? { cash: C.start, realized: 0, followed: [], lastSeen: {}, seen: new Set(), pos: {}, log: [], cycles: 0, errors: [], startedAt: Date.now() };
  const r4 = (n) => Math.round(n * 1e4) / 1e4;
  const j = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(r.status + " " + u); return r.json(); };
  const rows = (x) => (Array.isArray(x) ? x : x?.data || []);
  const med = (a) => { a = [...a].sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : 0; };
  const mid = async (a) => { try { const m = +(await j(`${CL}/midpoint?token_id=${a}`)).mid; return m > 0 ? m : null; } catch { return null; } };
  const log = (e) => { e.time = Date.now(); S.log.push(e); };
  const equity = () => S.cash + Object.values(S.pos).reduce((a, p) => a + p.shares * (p.last ?? 0), 0);

  async function leaders() {
    const l = rows(await j(`${D}/v2/leaderboard?category=overall&time_period=week&sort_by=PNL&limit=50`))
      .map((r) => ({ wallet: r.user_id.toLowerCase(), name: r.user_name, pnl: +r.pnl, volume: +r.volume, rank: r.rank }))
      .filter((x) => x.volume > 0).sort((a, b) => b.pnl - a.pnl).slice(0, C.top);
    S.followed = l;
  }
  async function trades(w) {
    return rows(await j(`${D}/v2/activity?user=${w}&type=TRADE&limit=50`)).map((r) => ({
      wallet: w, ts: +r.timestamp, tx: r.transaction_hash, cond: r.condition_id, asset: String(r.token_id), side: r.side,
      size: +r.size, usd: +r.usdc_size, price: +r.price, title: r.title, outcome: r.outcome })).filter((t) => t.asset && (t.side === "BUY" || t.side === "SELL"));
  }
  const endCache = {};
  async function endsAt(cond) {
    if (!(cond in endCache)) {
      const m = rows(await j(`${G}/markets?condition_ids=${cond}`))[0];
      endCache[cond] = m?.endDate ? Date.parse(m.endDate) : null;
    }
    return endCache[cond];
  }
  async function buy(t, who, typical) {
    const end = await endsAt(t.cond);
    if (!end || end - Date.now() > C.maxDays * 864e5) return log({ status: "SKIPPED", side: "BUY", who, title: t.title, outcome: t.outcome, reason: end ? `settles ${new Date(end).toISOString().slice(0, 10)}, more than ${C.maxDays} days out` : "no end date" });
    if (t.price < C.minP || t.price > C.maxP) return log({ status: "SKIPPED", side: "BUY", who, title: t.title, outcome: t.outcome, reason: `price ${t.price} out of range` });
    const conv = typical > 0 ? t.usd / typical : 1;
    const stake = Math.round(Math.max(C.minStake, Math.min(C.maxStake, equity() * C.maxPct, C.base * conv)) * 100) / 100;
    if (S.cash < stake) return log({ status: "SKIPPED", side: "BUY", who, title: t.title, outcome: t.outcome, reason: `no cash ($${S.cash.toFixed(2)})` });
    const price = (await mid(t.asset)) ?? t.price, shares = r4(stake / price);
    const p = S.pos[t.asset] ?? (S.pos[t.asset] = { asset: t.asset, cond: t.cond, title: t.title, outcome: t.outcome, shares: 0, cost: 0, who, last: price });
    p.shares = r4(p.shares + shares); p.cost = r4(p.cost + stake); p.last = price; S.cash = r4(S.cash - stake);
    log({ status: "FILLED", side: "BUY", who, title: t.title, outcome: t.outcome, price, usd: stake, reason: `trader $${t.usd.toFixed(0)} vs usual $${typical.toFixed(0)} (${conv.toFixed(1)}x)` });
  }
  async function sell(t, who) {
    const p = S.pos[t.asset];
    if (!p) return log({ status: "SKIPPED", side: "SELL", who, title: t.title, outcome: t.outcome, reason: "no matching position" });
    let rem = null;
    try { const x = rows(await j(`${D}/v2/positions?user=${t.wallet}&condition=${t.cond}`)).find((r) => String(r.token_id) === t.asset); rem = x ? +x.current_size : 0; } catch {}
    const f = rem === null ? 1 : Math.min(1, t.size / (t.size + rem));
    const sh = r4(p.shares * f), price = (await mid(t.asset)) ?? t.price, proceeds = r4(sh * price), costOut = r4(p.cost * (sh / p.shares)), pnl = r4(proceeds - costOut);
    p.shares = r4(p.shares - sh); p.cost = r4(p.cost - costOut); p.last = price; if (p.shares <= 1e-6) delete S.pos[t.asset];
    S.cash = r4(S.cash + proceeds); S.realized = r4(S.realized + pnl);
    log({ status: "FILLED", side: "SELL", who, title: t.title, outcome: t.outcome, price, usd: proceeds, pnl, reason: `sold ${(f * 100).toFixed(0)}%` });
  }
  async function markAndRedeem() {
    for (const p of Object.values(S.pos)) {
      try {
        // Gamma hides closed markets unless asked, so fall back to closed=true.
        const m = rows(await j(`${G}/markets?condition_ids=${p.cond}`))[0] ?? rows(await j(`${G}/markets?condition_ids=${p.cond}&closed=true`))[0];
        if (m) {
          const toks = JSON.parse(m.clobTokenIds || "[]").map(String), px = JSON.parse(m.outcomePrices || "[]").map(Number), i = toks.indexOf(p.asset);
          const v = i >= 0 ? px[i] : null;
          if (m.closed && (v === 0 || v === 1)) {
            const pay = r4(p.shares * v), pnl = r4(pay - p.cost); S.cash = r4(S.cash + pay); S.realized = r4(S.realized + pnl); delete S.pos[p.asset];
            log({ status: "REDEEMED", side: "REDEEM", who: p.who, title: p.title, outcome: p.outcome, price: v, usd: pay, pnl, reason: v === 1 ? "won" : "lost" });
            continue;
          }
          p.last = (await mid(p.asset)) ?? v ?? p.last;
        }
      } catch (e) { S.errors.push(String(e)); }
    }
  }
  async function cycle() {
    if (S.busy) return; S.busy = true;
    try {
      const now = Date.now() / 1000;
      for (const l of S.followed) {
        try {
          const ts = (await trades(l.wallet)).sort((a, b) => a.ts - b.ts);
          const typical = med(ts.filter((t) => t.side === "BUY").map((t) => t.usd));
          if (S.lastSeen[l.wallet] === undefined) { S.lastSeen[l.wallet] = ts.at(-1)?.ts ?? now; ts.forEach((t) => S.seen.add(t.tx + t.asset + t.side)); continue; }
          for (const t of ts) {
            const k = t.tx + t.asset + t.side;
            if (t.ts < S.lastSeen[l.wallet] || S.seen.has(k)) continue;
            S.seen.add(k); S.lastSeen[l.wallet] = Math.max(S.lastSeen[l.wallet], t.ts);
            try {
              if (now - t.ts > C.maxAge) { log({ status: "SKIPPED", side: t.side, who: l.name, title: t.title, outcome: t.outcome, reason: "too old" }); continue; }
              if (t.side === "BUY") await buy(t, l.name, typical); else await sell(t, l.name);
            } catch (e) { log({ status: "FAILED", side: t.side, who: l.name, title: t.title, reason: String(e) }); }
          }
        } catch (e) { S.errors.push(`${l.name}: ${e}`); }
      }
      await markAndRedeem();
      S.cycles++;
      if (S.cycles % 120 === 0) await leaders().catch((e) => S.errors.push(String(e)));
      localStorage.setItem("pbState", JSON.stringify({ ...S, seen: undefined }));
    } finally { S.busy = false; }
  }
  function summary() {
    const open = Object.values(S.pos), eq = equity();
    const closed = S.log.filter((e) => e.pnl !== undefined);
    const c = (s) => S.log.filter((e) => e.status === s).length;
    return {
      minutes: Math.round((Date.now() - S.startedAt) / 60000), cycles: S.cycles, cash: S.cash.toFixed(2), equity: eq.toFixed(2),
      totalPnl: (eq - C.start).toFixed(2), realized: S.realized.toFixed(2),
      unrealized: open.reduce((a, p) => a + p.shares * (p.last ?? 0) - p.cost, 0).toFixed(2),
      wins: closed.filter((e) => e.pnl > 0).length, losses: closed.filter((e) => e.pnl < 0).length,
      filled: c("FILLED"), skipped: c("SKIPPED"), failed: c("FAILED"), redeemed: c("REDEEMED"),
      open: open.map((p) => `${p.title} [${p.outcome}] cost $${p.cost.toFixed(2)} now $${(p.shares * (p.last ?? 0)).toFixed(2)} (${p.who})`),
      followed: S.followed.map((l) => `${l.name} $${Math.round(l.pnl)}`), recentErrors: S.errors.slice(-5),
    };
  }
  return { C, S, cycle, endsAt, leaders, summary, async start() { await leaders(); await cycle(); this.timer = setInterval(cycle, C.pollMs); return summary(); } };
})();
await window.PB.start();
