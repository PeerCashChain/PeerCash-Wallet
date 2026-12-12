// Swap config (ported from peercash-cex/config.js). Public values only — no keys.
// Operator-as-counterparty atomic swaps: PEER (PeerCash 620156) <-> USDC (Base 8453),
// using the same Komodo/GLEEC etomic-swap HTLC contracts.

export interface ChainCfg {
  key: string;
  name: string;
  chainId: number;
  rpcUrl: string;
  explorer: string;
  nativeSymbol: string;
  nativeDecimals: number;
  etomicSwap: string;
  forceLegacyGasPrice: string | null;
  usdc?: string;
  usdcDecimals?: number;
}

export const CHAINS: Record<"peercash" | "base", ChainCfg> = {
  peercash: {
    key: "peercash",
    name: "PeerCash",
    chainId: 620156,
    rpcUrl: "https://rpc.peercash.io",
    explorer: "https://explorer.peercash.io",
    nativeSymbol: "PEER",
    nativeDecimals: 18,
    // EtomicSwap HTLC on PeerCash mainnet (peercash-dex/deployments/620156.json).
    etomicSwap: "0x1de5c61E89475786Ea03667540a44FdC81A9cc3f",
    // RULE 3: force legacy gasPrice (auto-estimate is un-mineable at ~7 wei base fee).
    forceLegacyGasPrice: "2000000000", // 2 gwei
  },
  base: {
    key: "base",
    name: "Base",
    chainId: 8453,
    rpcUrl: "https://mainnet.base.org",
    explorer: "https://basescan.org",
    nativeSymbol: "ETH",
    nativeDecimals: 18,
    // EtomicSwap on Base — the operator's /markets returns the live address (baseSwap);
    // this is the fallback until that's wired. forceLegacyGasPrice null => EIP-1559.
    etomicSwap: "0x0000000000000000000000000000000000000000",
    forceLegacyGasPrice: null,
    usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", // Circle USDC on Base (6 dp)
    usdcDecimals: 6,
  },
};

export const MARKET = { base: "PEER", quote: "USDC", label: "PEER/USDC", priceDecimals: 4 };

// User locks first with the LONGER timelock; operator (locks second) gets the shorter
// one, so the operator always has a window to claim after the secret is revealed.
export const TIMELOCKS = {
  USER_LOCKTIME: 36 * 3600,
  OPERATOR_LOCKTIME: 18 * 3600,
  MIN_CLAIM_WINDOW: 2 * 3600,
};

// Operator quote/coordination service. Override at build with VITE_OPERATOR_API.
export const OPERATOR_API: string =
  (import.meta as { env?: Record<string, string> }).env?.VITE_OPERATOR_API ||
  "https://swapapi.peercash.io";

export type Side = "buy" | "sell";
export type ChainKey = "peercash" | "base";

// side "buy"  = user buys PEER with USDC: user locks USDC on Base, operator locks PEER on PeerCash.
// side "sell" = user sells PEER for USDC: user locks PEER on PeerCash, operator locks USDC on Base.
export function legsFor(side: Side): {
  userChain: ChainKey; userAsset: "PEER" | "USDC";
  opChain: ChainKey;   opAsset: "PEER" | "USDC";
} {
  if (side === "buy") {
    return { userChain: "base", userAsset: "USDC", opChain: "peercash", opAsset: "PEER" };
  }
  return { userChain: "peercash", userAsset: "PEER", opChain: "base", opAsset: "USDC" };
}
