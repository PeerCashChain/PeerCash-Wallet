// Client wrappers around the bundled KDF (Komodo DeFi Framework) engine.
// Every call goes through the Rust `kdf_rpc` command, which injects the per-launch
// RPC password server-side. Engine lifecycle (start/stop) is separate commands.

import { invoke } from "@tauri-apps/api/core";

// ── engine lifecycle ──────────────────────────────────────────────────────
export const startEngine = (password: string) => invoke<void>("start_kdf", { password });
export const stopEngine = () => invoke<void>("stop_kdf");
export const engineRunning = () => invoke<boolean>("kdf_running");

// ── generic RPC (password injected in Rust) ───────────────────────────────
async function rpc<T = unknown>(request: Record<string, unknown>): Promise<T> {
  return invoke<T>("kdf_rpc", { request });
}

// ── coin activation ───────────────────────────────────────────────────────
export const PEER_SWAP = "0x1de5c61E89475786Ea03667540a44FdC81A9cc3f";
export const PEER_SWAP_FALLBACK = "0xcf5E4dD53A7F914898b09d451040E78175125aa2";

export function enablePeer(rpcUrl = "https://rpc.peercash.io") {
  return rpc({
    method: "enable_eth_with_tokens",
    mmrpc: "2.0",
    params: {
      ticker: "PEER",
      nodes: [{ url: rpcUrl }],
      swap_contract_address: PEER_SWAP,
      fallback_swap_contract: PEER_SWAP_FALLBACK,
      required_confirmations: 3,
      erc20_tokens_requests: [],
    },
  });
}

// USDC on Base (ERC20 on the ETH-BASE platform, chain_id 8453). The HTLC swap
// contract on Base is the same deterministic CREATE address as PEER's. Enabling the
// token via enable_eth_with_tokens also activates ETH-BASE (needed for gas).
export const BASE_SWAP = "0x1de5c61E89475786Ea03667540a44FdC81A9cc3f";
export const BASE_RPC_NODES = [
  { url: "https://mainnet.base.org" },
  { url: "https://base.publicnode.com" },
  { url: "https://base-rpc.publicnode.com" },
];
export function enableUsdcBase() {
  return rpc({
    method: "enable_eth_with_tokens",
    mmrpc: "2.0",
    params: {
      ticker: "ETH-BASE",
      nodes: BASE_RPC_NODES,
      swap_contract_address: BASE_SWAP,
      fallback_swap_contract: BASE_SWAP,
      required_confirmations: 10,
      erc20_tokens_requests: [{ ticker: "USDC-BASE" }],
    },
  });
}

// Enable a coin if not already active; swallow "already activated" errors.
export async function ensureEnabled(coin: string): Promise<void> {
  try {
    if (coin === "PEER") await enablePeer();
    else if (coin === "USDC-BASE") await enableUsdcBase();
    else throw new Error("No activation configured for " + coin);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!/already|activated|initialized/i.test(msg)) throw e;
  }
}

// ── market data ───────────────────────────────────────────────────────────
export interface BookOrder { price: string; maxvolume?: string; base_max_volume?: string; uuid?: string }
export interface Book { asks: BookOrder[]; bids: BookOrder[] }
export const orderbook = (base: string, rel: string) => rpc<Book>({ method: "orderbook", base, rel });

// ── trading ───────────────────────────────────────────────────────────────
// LIMIT maker: post a resting SELL of `base` for `rel` at `price` (rel per base).
export const setprice = (base: string, rel: string, price: string, volume: string, max = false) =>
  rpc<{ result?: { uuid?: string } }>({ method: "setprice", base, rel, price, volume, max });
// MARKET taker: take the book now. buy = acquire base; sell = dispose base.
export const buy = (base: string, rel: string, price: string, volume: string) =>
  rpc<{ result?: { uuid?: string } }>({ method: "buy", base, rel, price, volume });
export const sell = (base: string, rel: string, price: string, volume: string) =>
  rpc<{ result?: { uuid?: string } }>({ method: "sell", base, rel, price, volume });

// ── account / orders / swaps ──────────────────────────────────────────────
export const myBalance = (coin: string) => rpc<{ balance: string }>({ method: "my_balance", coin });
export const myOrders = () => rpc<{ result?: { maker_orders?: Record<string, unknown>; taker_orders?: Record<string, unknown> } }>({ method: "my_orders" });
export const cancelOrder = (uuid: string) => rpc({ method: "cancel_order", uuid });
export const recentSwaps = (limit = 20) => rpc<{ result?: { swaps?: unknown[] } }>({ method: "my_recent_swaps", limit });

// Pairs the wallet offers. `relLabel` is the clean display ticker (the KDF rel
// ticker is USDC-BASE; users just see USDC).
export const PAIRS = [
  { base: "PEER", rel: "USDC-BASE", label: "PEER / USDC", baseLabel: "PEER", relLabel: "USDC" },
];
