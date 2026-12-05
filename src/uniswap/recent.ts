import { BASE_SEPOLIA } from "../constants.ts";

const ROUTER_TXS = `https://base-sepolia.blockscout.com/api/v2/addresses/${BASE_SEPOLIA.router}/transactions?filter=to`;

export type RecentTrade = {
  hash: string;
  url: string;
  at: string;
};

type RouterTx = {
  hash?: string;
  method?: string;
  timestamp?: string;
  status?: string;
};

/** Keeps successful Universal Router `execute` calls, the call the Trade API builds. */
export function mapRecentTrades(items: RouterTx[], limit = 5): RecentTrade[] {
  const trades: RecentTrade[] = [];
  for (const item of items) {
    if (item.method !== "execute" || item.status !== "ok" || !item.hash?.startsWith("0x")) continue;
    trades.push({
      hash: item.hash,
      url: `https://sepolia.basescan.org/tx/${item.hash}`,
      at: (item.timestamp ?? "").replace("T", " ").replace(/\.\d+Z$/, " UTC"),
    });
    if (trades.length === limit) break;
  }
  return trades;
}

let cached: { at: number; swaps: RecentTrade[] } | null = null;

export async function recentTradeSwaps(fetchImpl: typeof fetch = fetch): Promise<RecentTrade[]> {
  if (cached && Date.now() - cached.at < 10_000) return cached.swaps;
  const response = await fetchImpl(ROUTER_TXS);
  if (!response.ok) throw new Error(`router history failed: ${response.status}`);
  const body = (await response.json()) as { items?: RouterTx[] };
  const swaps = mapRecentTrades(body.items ?? []);
  cached = { at: Date.now(), swaps };
  return swaps;
}
