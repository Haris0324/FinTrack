/**
 * THORNode access with automatic fallback.
 *
 * THORChain is a decentralised cross-chain exchange: it swaps native BTC <-> ETH (and other chains)
 * directly between the user's own wallets, without an exchange account. FinTrack only reads public
 * THORNode data (quotes, vault addresses, transaction status); the user's wallet signs every transaction.
 *
 * Public THORNode hosts come and go (thornode.ninerealms.com does not resolve on some networks), so
 * requests try each base URL in order. Override with THORNODE_API_BASES="https://a,https://b".
 */
const DEFAULT_BASES = [
  "https://gateway.liquify.com/chain/thorchain_api",
  "https://thornode.ninerealms.com",
];

export function thornodeBases(): string[] {
  const configured = (process.env.THORNODE_API_BASES || "")
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter((s) => /^https:\/\/[^\s]+$/.test(s));
  return Array.from(new Set([...configured, ...DEFAULT_BASES]));
}

/**
 * GET a THORNode path (e.g. "/thorchain/inbound_addresses"). Returns the first response that is not a
 * network failure or 5xx/429; 4xx answers (a real rejection) are returned as-is and not retried.
 */
export async function thornodeFetch(path: string, timeoutMs = 8_000): Promise<Response> {
  let lastError: unknown = new Error("THORNODE_UNAVAILABLE");
  for (const base of thornodeBases()) {
    try {
      const response = await fetch(`${base}${path}`, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
      if (response.status === 429 || response.status >= 500) {
        lastError = new Error(`THORNODE_HTTP_${response.status}`);
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("THORNODE_UNAVAILABLE");
}

export type ChainStatus = { chain: string; tradingOpen: boolean; halted: boolean; paused: boolean };

/** Live trading status of the chains FinTrack swaps between (from THORChain's inbound_addresses). */
export async function thorchainNetworkStatus(chains = ["BTC", "ETH"]): Promise<ChainStatus[]> {
  const response = await thornodeFetch("/thorchain/inbound_addresses", 6_000);
  if (!response.ok) throw new Error("THORNODE_UNAVAILABLE");
  const rows: unknown = await response.json();
  if (!Array.isArray(rows)) throw new Error("THORNODE_UNAVAILABLE");
  return chains.map((chain) => {
    const row = rows.find((r) => r && typeof r === "object" && (r as { chain?: unknown }).chain === chain) as Record<string, unknown> | undefined;
    const halted = !row || row.halted !== false;
    const paused = Boolean(row && (row.global_trading_paused === true || row.chain_trading_paused === true));
    return { chain, halted, paused, tradingOpen: !halted && !paused };
  });
}
