// One-off: sell every open crypto bet at the current price (paper). Settled ones are cashed out at
// their result instead. Run by the workflow when data/sell-crypto.flag exists.
import { getMidpoint, getResolution } from "./api.ts";
import { loadState, saveState, appendTrade } from "./store.ts";
import { isCrypto } from "./rules.ts";

const s = loadState();
const r4 = (n: number) => Math.round(n * 1e4) / 1e4;
let total = 0;
for (const p of Object.values(s.positions)) {
  if (!isCrypto(p.title, p.game ?? "")) continue;
  const res = await getResolution(p.conditionId, p.asset);
  const settled = res.closed && (res.value === 0 || res.value === 1);
  const price = settled ? res.value! : (await getMidpoint(p.asset)) ?? res.value ?? p.lastPrice ?? 0;
  const proceeds = r4(p.shares * price), pnl = r4(proceeds - p.cost);
  s.cash = r4(s.cash + proceeds); s.realizedPnl = r4(s.realizedPnl + pnl); total += pnl;
  delete s.positions[p.asset];
  appendTrade({ id: `sell-crypto:${p.asset}`, time: Date.now(), status: settled ? "REDEEMED" : "FILLED", side: settled ? "REDEEM" : "SELL",
    trader: p.copiedFrom, traderName: s.followed.find((l) => l.wallet === p.copiedFrom)?.name ?? "", title: p.title, slug: p.slug,
    outcome: p.outcome, asset: p.asset, price, shares: p.shares, usd: proceeds, pnl,
    reason: settled ? (price === 1 ? "market resolved: won" : "market resolved: lost") : "sold: closing all crypto bets (your call)" });
}
saveState(s);
console.log(`Crypto bets closed. Total P&L on them: $${total.toFixed(2)}`);
