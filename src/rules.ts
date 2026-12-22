// Shared rules for what counts as "the same bet", used by the bot and by one-off scripts.

// Crypto price markets (Bitcoin/Ethereum above/below/dip/reach/up-or-down etc.).
const CRYPTO_RE = /\b(bitcoin|btc|ethereum|ether|eth|solana|xrp|ripple|dogecoin|doge|cardano|litecoin|bnb|hyperliquid|crypto|memecoin|stablecoin)\b|\bSOL\b/i;
export const isCrypto = (title: string, game = "") =>
  CRYPTO_RE.test(title) || /bitcoin|ethereum|solana|xrp|crypto|\bbtc\b|\beth\b/.test(game.replace(/-/g, " "));

// Which coin a crypto market is about, so we hold at most one bet per coin.
export function coinOf(title: string, game = ""): string {
  const t = `${title} ${game.replace(/-/g, " ")}`.toLowerCase();
  if (/\b(bitcoin|btc)\b/.test(t)) return "BTC";
  if (/\b(ethereum|ether|eth)\b/.test(t)) return "ETH";
  if (/\b(solana|sol)\b/.test(t)) return "SOL";
  if (/\b(xrp|ripple)\b/.test(t)) return "XRP";
  if (/\b(dogecoin|doge)\b/.test(t)) return "DOGE";
  return "OTHER-CRYPTO";
}

// The "question" a market belongs to. Markets in one question are different lines or ranges of the
// same thing (O/U 230.5 vs 231.5, spread -1.5 vs -2.5, temperature 30-31°F vs 32-33°F), so holding
// one of them means we skip the rest. For sports, the winner, spread and total of one game are
// separate questions; for other events the whole event is one question.
export const questionOf = (game: string, kind: string) => (kind ? `${game}:${kind}` : game);
