// Copy-trading bot (paper mode): follows the top Polymarket traders by P&L and
// mirrors their trades with a fixed stake, the way the tutorial video does.
import { config } from "./config.ts";
import { getMarketMeta, getBestAsk, getLeaders, getTrades, getMidpoint, getResolution, getTraderPositionSize, type Trade, type Leader } from "./api.ts";
import { findUsEvent, matchMarket, matchShipping, matchWeather, usQuote, usSettlement, usFill } from "./us.ts";
import { loadState, saveState, appendTrade, loadTrades, type State, type LogEntry } from "./store.ts";

if (config.mode !== "paper") {
  console.error(`MODE=${config.mode} is not supported. This bot only paper-trades; live trading has not been set up.`);
  process.exit(1);
}

const once = process.argv.includes("--once");
let running = true;
const stop = () => { running = false; console.log("Stopping after this cycle…"); };
process.on("SIGINT", stop); process.on("SIGTERM", stop);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const r4 = (n: number) => Math.round(n * 1e4) / 1e4;

function entry(t: Trade, who: Leader | undefined, p: Partial<LogEntry>): LogEntry {
  return { id: `${t.txHash}:${t.asset}:${t.side}`, time: Date.now(), status: "SKIPPED", side: t.side,
    trader: t.wallet, traderName: who?.name ?? "", title: t.title, slug: t.slug, outcome: t.outcome,
    asset: t.asset, price: null, shares: 0, usd: 0, pnl: null, sourceTx: t.txHash, ...p };
}

async function refreshLeaders(s: State) {
  const leaders = (await getLeaders(50)).filter((l) => l.volume > 0).sort((a, b) => b.pnl - a.pnl).slice(0, config.topTraders);
  if (!leaders.length) throw new Error("Leaderboard came back empty");
  s.followed = leaders;
  console.log(`Following top ${leaders.length} traders (${config.leaderboardPeriod} P&L):`);
  for (const l of leaders) console.log(`  #${l.rank} ${l.name || l.wallet}  pnl $${l.pnl.toFixed(0)}  vol ${l.volume.toFixed(0)} sh`);
}

// Size like the pro: a bet twice as big as their usual one gets twice our base stake.
function stakeFor(s: State, t: Trade, typicalUsd: number): { usd: number; note: string } {
  const conviction = typicalUsd > 0 ? t.usdcSize / typicalUsd : 1;
  const equity = s.cash + Object.values(s.positions).reduce((a, p) => a + p.shares * (p.lastPrice ?? 0), 0);
  const cap = Math.min(config.maxStakeUsd, equity * config.maxStakePct);
  const usd = Math.round(Math.min(cap, config.tradeUsd * conviction) * 100) / 100;
  return { usd, note: `trader bet $${t.usdcSize.toFixed(0)} vs usual $${typicalUsd.toFixed(0)} (${conviction.toFixed(1)}x)` };
}

// Crypto price markets (Bitcoin/Ethereum above/below/up-or-down etc.).
import { isCrypto, coinOf, questionOf } from "./rules.ts";

const median = (xs: number[]) => { const a = [...xs].sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : 0; };

async function copyBuy(s: State, t: Trade, who: Leader | undefined, typicalUsd: number) {
  if (config.blockedTraders.includes(t.wallet.toLowerCase()))
    return appendTrade(entry(t, who, { reason: "not following this trader (your call); only their sells on bets we hold are copied" }));
  // One buy per bet (Michael, Dec 29): no adds from any trader, and no buying back a bet we already sold.
  const held = Object.values(s.positions).find((p) => p.conditionId === t.conditionId);
  if (held) return appendTrade(entry(t, who, { reason: held.asset === t.asset ? "already bought this bet; one buy per bet, no adds" : `we already hold the other side (${held.outcome})` }));
  if ((s.bought ??= []).includes(t.conditionId) || s.bought.includes(t.asset))
    return appendTrade(entry(t, who, { reason: "already bought this bet earlier; one buy per bet, no rebuys" }));
  const meta = await getMarketMeta(t.conditionId);
  const { end, game, kind } = meta;
  if (!end || end - Date.now() > config.maxDaysToSettle * 864e5)
    return appendTrade(entry(t, who, { reason: end ? `settles ${new Date(end).toISOString().slice(0, 10)}, more than ${config.maxDaysToSettle} days out` : "no settle date" }));
  if (t.price < config.minPrice || t.price > config.maxPrice)
    return appendTrade(entry(t, who, { reason: `price ${t.price} outside ${config.minPrice}-${config.maxPrice}` }));
  // Never hold both sides of the same bet (happens when two copied traders disagree).
  const other = Object.values(s.positions).find((p) => p.conditionId === t.conditionId && p.asset !== t.asset && p.shares > 0);
  if (other) return appendTrade(entry(t, who, { reason: `we already hold the other side (${other.outcome})` }));
  // Fill in what we know about open bets (older positions were saved without it).
  for (const p of Object.values(s.positions)) {
    if (p.question === undefined) {
      const m = await getMarketMeta(p.conditionId).catch(() => ({ game: p.conditionId, kind: "" }));
      p.game = m.game; p.question = questionOf(m.game, m.kind);
    }
    if (p.crypto === undefined) p.crypto = isCrypto(p.title, p.game ?? "");
    if (p.crypto && !p.coin) p.coin = coinOf(p.title, p.game ?? "");
  }
  const question = questionOf(game, kind);
  // No overlapping bets: if we hold any line/range of this same question, skip the others (either side).
  const overlap = Object.values(s.positions).find((p) => p.question === question && p.conditionId !== t.conditionId);
  if (overlap) return appendTrade(entry(t, who, { reason: `overlaps a bet we hold: ${overlap.title} (${overlap.outcome})` }));
  const crypto = isCrypto(t.title, game);
  const coin = crypto ? coinOf(t.title, game) : undefined;
  if (crypto) {
    const openCrypto = Object.values(s.positions).filter((p) => p.crypto);
    // One bet per coin, no adds: crypto markets on one coin all ride on the same price.
    const sameCoin = openCrypto.find((p) => p.coin === coin);
    if (sameCoin) return appendTrade(entry(t, who, { reason: `already have a ${coin} bet open (${sameCoin.title}); one per coin, no adds` }));
    if (openCrypto.length >= config.cryptoMaxOpen)
      return appendTrade(entry(t, who, { reason: `crypto limit: ${openCrypto.length} crypto bets already open (max ${config.cryptoMaxOpen})` }));
  }
  const minStake = crypto ? config.cryptoMinStakeUsd : config.minStakeUsd;
  const sized = stakeFor(s, t, typicalUsd);
  if (sized.usd < minStake)
    return appendTrade(entry(t, who, { reason: `too small: would be $${sized.usd.toFixed(2)}, minimum is $${minStake}` }));
  // Hard limit per bet (market): every add, every trader and live buys on the same bet count together.
  // A different bet on the same game (e.g. the winner vs the over/under) has its own limit.
  let onGame = 0;
  for (const p of Object.values(s.positions)) if (p.conditionId === t.conditionId) onGame += p.cost;
  const longShot = t.price < config.longShotPrice;
  const equity = s.cash + Object.values(s.positions).reduce((a, p) => a + p.shares * (p.lastPrice ?? 0), 0);
  let cap = Math.round(equity * (crypto ? config.cryptoMaxPct : config.maxPerGamePct) * 100) / 100;
  if (config.maxPerGameUsd > 0) cap = Math.min(cap, config.maxPerGameUsd);
  if (longShot) cap = Math.min(cap, config.maxLongShotPerGameUsd);
  const room = Math.round((cap - onGame) * 100) / 100;
  if (room < minStake)
    return appendTrade(entry(t, who, { reason: `bet limit: already $${onGame.toFixed(2)} on this bet (max $${cap.toFixed(2)} = ${(crypto ? config.cryptoMaxPct : config.maxPerGamePct) * 100}% of the account${longShot ? ", long shot" : ""})` }));
  const stake = Math.min(sized.usd, room);
  const note = `trader paid ${t.price} · ` + sized.note + (stake < sized.usd ? ` · trimmed to $${stake} by the $${cap.toFixed(2)} bet limit` : "");
  if (s.cash < stake)
    return appendTrade(entry(t, who, { reason: `not enough cash ($${s.cash.toFixed(2)}) for $${stake}` }));
  // Polymarket US: only bets it also offers, bought at its asking price, with its taker fee.
  let us: { slug: string; long: boolean } | undefined;
  let usFillRes: Awaited<ReturnType<typeof usFill>> = null;
  let price: number | null;
  if (config.usOnly) {
    const held = s.positions[t.asset];
    if (held && !held.usSlug) return appendTrade(entry(t, who, { reason: "bet is from before the Polymarket US switch; no adds" }));
    if (held?.usSlug) us = { slug: held.usSlug, long: !!held.usLong };
    else {
      const endIso = end ? new Date(end).toISOString() : undefined;
      const ship = (await matchShipping(meta.question, t.outcome, endIso)) ?? (await matchWeather(meta.question, t.outcome, meta.source, endIso));
      const ev = ship ? null : await findUsEvent(game, meta.eventTitle, meta.start);
      if (!ship && !ev) return appendTrade(entry(t, who, { reason: "not offered on Polymarket US (no such game there)" }));
      const pick = ship ?? matchMarket(ev!, { question: meta.question, kind, line: meta.line, outcome: t.outcome, outcomes: meta.outcomes });
      if (typeof pick === "string") return appendTrade(entry(t, who, { reason: `not offered on Polymarket US: ${pick}` }));
      us = pick;
    }
    const q = await usQuote(us.slug, us.long);
    if (q.state && q.state !== "MARKET_STATE_OPEN") return appendTrade(entry(t, who, { reason: `Polymarket US market not open (${q.state})` }));
    // Walk the US order book for the whole stake (fee included), like a real market order.
    usFillRes = await usFill(us.slug, us.long, "buy", { usd: stake });
    if (!usFillRes) return appendTrade(entry(t, who, { reason: "no one selling on Polymarket US right now (empty book or below minimum size)" }));
    price = usFillRes.avgPx;
  } else price = await getBestAsk(t.asset); // international order book
  if (price === null) return appendTrade(entry(t, who, { reason: "no one selling right now (no asking price)" }));
  // The 2c-98c rule applies to the price WE pay, not just the trader's (thin markets can be far apart).
  if (price < config.minPrice || price > config.maxPrice)
    return appendTrade(entry(t, who, { reason: `asking price ${price} outside ${config.minPrice}-${config.maxPrice} (trader paid ${t.price})` }));
  const gap = (price - t.price) / t.price, pct = (x: number) => `${Math.round(x * 1000) / 10}%`;
  if (gap > config.maxSlippageUpPct)
    return appendTrade(entry(t, who, { reason: `slippage: ${usFillRes ? "average fill" : "asking"} ${price} vs trader's ${t.price} (${pct(gap)} higher, max ${pct(config.maxSlippageUpPct)})` }));
  if (-gap > config.maxSlippagePct)
    return appendTrade(entry(t, who, { reason: `price moved: ${usFillRes ? "average fill" : "asking"} ${price} vs trader's ${t.price} (${pct(-gap)} lower, max ${pct(config.maxSlippagePct)})` }));
  if (config.budgetUsd > 0) {
    const inPlay = Object.values(s.positions).reduce((a, p) => a + p.cost, 0);
    if (inPlay + stake > config.budgetUsd + 1e-9)
      return appendTrade(entry(t, who, { reason: `over budget: $${inPlay.toFixed(2)} already in open bets + $${stake} > $${config.budgetUsd} budget` }));
  }
  // US: exactly what the book walk filled (whole hundredths of a contract), paying price + fee within the stake.
  const fee = usFillRes ? usFillRes.fee : 0;
  const shares = usFillRes ? usFillRes.contracts : r4(stake / price);
  const paid = usFillRes ? r4(usFillRes.notional + fee) : stake;
  const pos = s.positions[t.asset] ?? { asset: t.asset, conditionId: t.conditionId, title: t.title, slug: t.slug,
    outcome: t.outcome, shares: 0, cost: 0, copiedFrom: t.wallet, openedAt: Date.now(), lastPrice: price, game, crypto, question, coin,
    ...(us ? { usSlug: us.slug, usLong: us.long, fees: 0 } : {}) };
  pos.shares = r4(pos.shares + shares); pos.cost = r4(pos.cost + paid); pos.lastPrice = price;
  if (us) pos.fees = r4((pos.fees ?? 0) + fee);
  s.positions[t.asset] = pos;
  (s.bought ??= []).push(t.conditionId, t.asset);
  s.cash = r4(s.cash - paid);
  const how = usFillRes ? ` · Polymarket US ${us!.slug} · ${shares} contracts avg ${price}${usFillRes.levels > 1 ? ` over ${usFillRes.levels} price levels` : ""}${usFillRes.partial ? " (book ran out, partial fill)" : ""} · fee $${fee.toFixed(2)}` : "";
  appendTrade(entry(t, who, { status: "FILLED", price, shares, usd: paid, fee: us ? fee : undefined, reason: note + how }));
}

async function copySell(s: State, t: Trade, who?: Leader) {
  const pos = s.positions[t.asset];
  if (!pos || pos.shares <= 0) return appendTrade(entry(t, who, { reason: "no matching position to sell" }));
  // Sell the same fraction of our position as the trader sold of theirs.
  const remaining = await getTraderPositionSize(t.wallet, t.conditionId, t.asset);
  const fraction = remaining === null ? 1 : Math.min(1, t.size / (t.size + remaining));
  const shares = r4(pos.shares * fraction);
  if (shares < 0.01) return appendTrade(entry(t, who, { reason: "trader sold a tiny slice; nothing to mirror" }));
  let price: number, fee = 0, sold = shares, gross: number;
  if (pos.usSlug) {
    // Walk the bids for the contracts we sell, like a real market order; fee comes out of the proceeds.
    const f = await usFill(pos.usSlug, !!pos.usLong, "sell", { contracts: shares });
    if (!f) return appendTrade(entry(t, who, { reason: "no buyers on Polymarket US right now; holding" }));
    sold = f.contracts; price = f.avgPx; fee = f.fee; gross = f.notional;
  } else { price = (await getMidpoint(t.asset)) ?? t.price; gross = shares * price; }
  const proceeds = r4(gross - fee);
  const costOut = r4(pos.cost * (sold / pos.shares));
  const pnl = r4(proceeds - costOut);
  pos.shares = r4(pos.shares - sold); pos.cost = r4(pos.cost - costOut); pos.lastPrice = price;
  if (pos.shares <= 1e-6) delete s.positions[t.asset];
  s.cash = r4(s.cash + proceeds); s.realizedPnl = r4(s.realizedPnl + pnl);
  appendTrade(entry(t, who, { status: "FILLED", price, shares: sold, usd: proceeds, pnl, fee: pos.usSlug ? fee : undefined,
    reason: `sold ${(fraction * 100).toFixed(0)}% (mirrors trader)` + (pos.usSlug ? ` · Polymarket US ${sold} contracts avg ${price}${sold < shares ? " (book ran out, partial)" : ""} · fee $${fee.toFixed(2)}` : "") }));
}

// Mark positions to market and auto-redeem any that have resolved.
async function markAndRedeem(s: State) {
  for (const pos of Object.values(s.positions)) {
    if (pos.usSlug) {
      // Worth what we could sell it for right now on Polymarket US; check settlement once trading stops.
      const q = await usQuote(pos.usSlug, !!pos.usLong);
      if (q.state === "MARKET_STATE_OPEN" || q.state === "MARKET_STATE_PREOPEN") {
        // Value = what selling the whole bet would net right now (walking the bids, after the fee).
        const f = await usFill(pos.usSlug, !!pos.usLong, "sell", { contracts: pos.shares }).catch(() => null);
        if (f && f.contracts > 0) pos.lastPrice = r4((f.notional - f.fee + (pos.shares - f.contracts) * 0) / pos.shares);
        else if (q.sell !== null) pos.lastPrice = q.sell;
        continue;
      }
      if (q.sell !== null) pos.lastPrice = q.sell;
      const v = await usSettlement(pos.usSlug, !!pos.usLong);
      if (v !== null) {
        const payout = r4(pos.shares * v), pnl = r4(payout - pos.cost);
        s.cash = r4(s.cash + payout); s.realizedPnl = r4(s.realizedPnl + pnl);
        delete s.positions[pos.asset];
        appendTrade({ id: `redeem:${pos.asset}`, time: Date.now(), status: "REDEEMED", side: "REDEEM", trader: pos.copiedFrom,
          traderName: s.followed.find((l) => l.wallet === pos.copiedFrom)?.name ?? "", title: pos.title, slug: pos.slug,
          outcome: pos.outcome, asset: pos.asset, price: v, shares: pos.shares, usd: payout, pnl,
          reason: (v >= 0.99 ? "market resolved: won" : v <= 0.01 ? "market resolved: lost" : `market settled at ${v}`) + " (Polymarket US)" });
        continue;
      }
      continue;
    }
    const res = await getResolution(pos.conditionId, pos.asset);
    if (res.closed && res.value !== null && (res.value === 0 || res.value === 1)) {
      const payout = r4(pos.shares * res.value), pnl = r4(payout - pos.cost);
      s.cash = r4(s.cash + payout); s.realizedPnl = r4(s.realizedPnl + pnl);
      delete s.positions[pos.asset];
      appendTrade({ id: `redeem:${pos.asset}`, time: Date.now(), status: "REDEEMED", side: "REDEEM", trader: pos.copiedFrom,
        traderName: s.followed.find((l) => l.wallet === pos.copiedFrom)?.name ?? "", title: pos.title, slug: pos.slug,
        outcome: pos.outcome, asset: pos.asset, price: res.value, shares: pos.shares, usd: payout, pnl,
        reason: res.value === 1 ? "market resolved: won" : "market resolved: lost" });
      continue;
    }
    pos.lastPrice = (await getMidpoint(pos.asset)) ?? res.value ?? pos.lastPrice;
  }
}

async function cycle(s: State) {
  const nowSec = Math.floor(Date.now() / 1000);
  for (const leader of s.followed) {
    try {
      const trades = (await getTrades(leader.wallet)).sort((a, b) => a.timestamp - b.timestamp);
      const typicalUsd = median(trades.filter((t) => t.side === "BUY").map((t) => t.usdcSize));
      const last = s.lastSeen[leader.wallet];
      if (last === undefined) {
        // First time we see this trader: remember where they are, don't copy history.
        s.lastSeen[leader.wallet] = trades.at(-1)?.timestamp ?? nowSec;
        trades.forEach((t) => s.seenTx.push(`${t.txHash}:${t.asset}:${t.side}`));
        continue;
      }
      for (const t of trades) {
        const key = `${t.txHash}:${t.asset}:${t.side}`;
        if (t.timestamp < last || s.seenTx.includes(key)) continue;
        s.seenTx.push(key);
        s.lastSeen[leader.wallet] = Math.max(s.lastSeen[leader.wallet], t.timestamp);
        try {
          if (nowSec - t.timestamp > config.maxTradeAgeSec) { appendTrade(entry(t, leader, { reason: "trade too old to copy" })); continue; }
          if (t.side === "BUY") await copyBuy(s, t, leader, typicalUsd); else await copySell(s, t, leader);
        } catch (err) {
          appendTrade(entry(t, leader, { status: "FAILED", reason: String((err as Error).message ?? err) }));
        }
        saveState(s);
      }
    } catch (err) {
      console.error(`Could not read trades for ${leader.name || leader.wallet}: ${(err as Error).message}`);
    }
  }
  try { await markAndRedeem(s); } catch (err) { console.error(`Mark/redeem failed: ${(err as Error).message}`); }
  saveState(s);
}

async function main() {
  const s = loadState();
  // Backfill the one-buy-per-bet list from this run's log and open bets.
  s.bought ??= [];
  for (const t of loadTrades()) if (t.side === "BUY" && t.status === "FILLED" && !s.bought.includes(t.asset)) s.bought.push(t.asset);
  for (const p of Object.values(s.positions)) if (!s.bought.includes(p.conditionId)) s.bought.push(p.conditionId, p.asset);
  console.log(`Polymarket copy bot — PAPER mode, base $${config.tradeUsd}/trade ($${config.minStakeUsd}-$${config.maxStakeUsd}, scaled to trader conviction), polling every ${config.pollMs / 1000}s, cash $${s.cash.toFixed(2)}`);
  await refreshLeaders(s);
  saveState(s);
  let n = 0;
  while (running) {
    await cycle(s); n++;
    const open = Object.values(s.positions);
    const value = open.reduce((a, p) => a + p.shares * (p.lastPrice ?? 0), 0);
    console.log(`[cycle ${n}] cash $${s.cash.toFixed(2)} | open ${open.length} worth $${value.toFixed(2)} | realized $${s.realizedPnl.toFixed(2)}`);
    if (once) break;
    if (n % 120 === 0) await refreshLeaders(s).catch((e) => console.error(`Leaderboard refresh failed: ${e.message}`)); // ~hourly
    for (let w = 0; running && w < config.pollMs; w += 1000) await sleep(1000);
  }
  saveState(s);
}

main().catch((err) => { console.error(err); process.exit(1); });
