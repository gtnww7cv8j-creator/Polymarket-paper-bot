// Print the traders the bot would follow right now.
import { config } from "./config.ts";
import { getLeaders } from "./api.ts";
const leaders = (await getLeaders(50)).filter((l) => l.volume > 0).sort((a, b) => b.pnl - a.pnl).slice(0, config.topTraders);
console.table(leaders.map((l) => ({ rank: l.rank, name: l.name, wallet: l.wallet, pnl: Math.round(l.pnl), volume: Math.round(l.volume) })));
