// Atomic-swap flow for the wallet — ported from peercash-cex/web/app.js.
// The ONLY structural change vs the web client: every on-chain write goes through
// the Rust backend's `swap_sign_send` (keystore key) instead of a MetaMask signer.
// Reads + HTLC crypto come from ./htlc. The operator service (peercash-cex) is the
// counterparty; this is the non-custodial taker side.

import { invoke } from "@tauri-apps/api/core";
import { ethers } from "ethers";
import { CHAINS, TIMELOCKS, OPERATOR_API, legsFor, type Side, type ChainKey } from "./config";
import * as HTLC from "./htlc";

export interface Market {
  market: string;
  buyPrice: string;
  sellPrice: string;
  mid: string;
  operator: string;
  peercashSwap: string;
  baseSwap: string;
  usdc: string;
  usdcDecimals: number;
}

export interface SwapInstructions {
  lockChain: ChainKey;
  lockContract: string;
  lockToken: string;
  lockAmount: string;
  receiver: string;
  secretHash: string;
  lockTime: number;
}

export interface SwapRec {
  id: string;
  side: Side;
  secret?: string;
  secretHash: string;
  amountPeer: string;
  amountUsdc: string;
  price: string;
  userLockTime: number;
  createdAt: number;
  status: string;
  opStatus?: string;
  userLockTx?: string;
  claimTx?: string;
  refundTx?: string;
  instructions?: SwapInstructions;
}

// Generous gas limits (approve ~45k, locks ~90-120k, claim/refund ~80k).
const GAS = { approve: 100_000, lockNative: 150_000, lockErc20: 220_000, claim: 160_000, refund: 160_000 };

type OnStatus = (msg: string) => void;

// ---- operator API --------------------------------------------------------
async function api<T = unknown>(path: string, opts?: RequestInit): Promise<T> {
  const r = await fetch(OPERATOR_API + path, opts);
  if (!r.ok) {
    let msg = `HTTP ${r.status}`;
    try { msg = ((await r.json()) as { error?: string }).error || msg; } catch { /* ignore */ }
    throw new Error(msg);
  }
  return r.json() as Promise<T>;
}

export async function fetchMarket(): Promise<Market> {
  const [m] = await api<Market[]>("/markets");
  return m;
}

// ---- local store (secret stays client-side) ------------------------------
const LS = "pcx_swaps";
export function loadSwaps(): SwapRec[] {
  try { return JSON.parse(localStorage.getItem(LS) || "[]"); } catch { return []; }
}
function saveSwaps(a: SwapRec[]) { localStorage.setItem(LS, JSON.stringify(a)); }
export function upsert(s: Partial<SwapRec> & { id: string }) {
  const a = loadSwaps();
  const i = a.findIndex((x) => x.id === s.id);
  if (i >= 0) a[i] = { ...a[i], ...s };
  else a.unshift(s as SwapRec);
  saveSwaps(a);
}
const getLocal = (id: string) => loadSwaps().find((x) => x.id === id);

// ---- signing via the Rust backend ----------------------------------------
function signSend(chain: ChainKey, to: string, data: string, valueWei: string, gasLimit: number, password: string): Promise<string> {
  return invoke<string>("swap_sign_send", { chain, to, data, valueWei, gasLimit, password });
}

const swapAddrFor = (chain: ChainKey, market: Market) =>
  chain === "peercash" ? CHAINS.peercash.etomicSwap : market.baseSwap;

async function pollUntil(id: string, statuses: string[], timeoutMs = 600_000): Promise<SwapRec> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const s = await api<SwapRec & { note?: string }>(`/swap/${id}`);
    upsert({ id, opStatus: s.status });
    if (statuses.includes(s.status)) return s;
    if (["failed", "expired", "refunded"].includes(s.status))
      throw new Error("operator status: " + s.status + (s.note ? ` (${s.note})` : ""));
    await new Promise((r) => setTimeout(r, 4000));
  }
  throw new Error("timed out waiting for operator");
}

// ---- the flow ------------------------------------------------------------
export async function startSwap(opts: {
  side: Side; amountPeer: string; account: string; password: string; onStatus?: OnStatus;
}): Promise<void> {
  const { side, amountPeer, account, password } = opts;
  const onStatus = opts.onStatus || (() => {});

  const secret = HTLC.randomSecret();
  const secretHash = HTLC.secretHashOf(secret);

  onStatus("Requesting quote…");
  const created = await api<SwapRec>("/swap", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ side, amountPeer, userBaseAddr: account, userPeerAddr: account, secretHash }),
  });
  const instr = created.instructions;
  if (!instr) throw new Error("operator did not return lock instructions");

  upsert({
    id: created.id, side, secret, secretHash,
    amountPeer: created.amountPeer, amountUsdc: created.amountUsdc, price: created.price,
    userLockTime: created.userLockTime, createdAt: created.createdAt, status: "quoted", instructions: instr,
  });

  // 1) user locks their leg exactly as the operator instructed
  const userChain = instr.lockChain;
  const isUsdc = instr.lockToken.toLowerCase() !== HTLC.ZERO_ADDR;
  if (isUsdc) {
    const need = BigInt(instr.lockAmount);
    const allow = await HTLC.allowance(userChain, instr.lockToken, account, instr.lockContract);
    if (allow < need) {
      onStatus("Approving USDC…");
      const h = await signSend(userChain, instr.lockToken, HTLC.encodeApprove(instr.lockContract, ethers.MaxUint256), "0", GAS.approve, password);
      await HTLC.waitForReceipt(userChain, h);
    }
    onStatus("Locking your USDC…");
    const data = HTLC.encodeErc20Payment(created.id, need, instr.lockToken, instr.receiver, secretHash, instr.lockTime);
    const h = await signSend(userChain, instr.lockContract, data, "0", GAS.lockErc20, password);
    await HTLC.waitForReceipt(userChain, h);
    upsert({ id: created.id, status: "user_locked", userLockTx: h });
  } else {
    onStatus("Locking your PEER…");
    const data = HTLC.encodeEthPayment(created.id, instr.receiver, secretHash, instr.lockTime);
    const h = await signSend(userChain, instr.lockContract, data, instr.lockAmount, GAS.lockNative, password);
    await HTLC.waitForReceipt(userChain, h);
    upsert({ id: created.id, status: "user_locked", userLockTx: h });
  }

  await api(`/swap/${created.id}/locked`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userLockTx: getLocal(created.id)?.userLockTx }),
  });

  // 2) wait for the operator to lock the counter-leg
  onStatus("Waiting for operator to lock the counter-leg…");
  await pollUntil(created.id, ["op_locked", "user_claimed", "completed"]);

  // 3) verify + claim (reveals the secret on-chain)
  await claimSwap(created.id, account, password, onStatus);
}

// Verify the operator's leg is safe, then claim it (also used to resume).
export async function claimSwap(id: string, account: string, password: string, onStatus: OnStatus = () => {}): Promise<void> {
  const s = getLocal(id);
  if (!s || !s.secret) throw new Error("Missing local secret for this swap");
  const market = await fetchMarket();
  const { opChain, opAsset } = legsFor(s.side);
  const swapAddr = swapAddrFor(opChain, market);
  const token = opAsset === "USDC" ? market.usdc : HTLC.ZERO_ADDR;
  const amount = opAsset === "USDC" ? BigInt(s.amountUsdc) : BigInt(s.amountPeer);

  onStatus("Verifying operator leg…");
  const v = await HTLC.verifyPayment(opChain, swapAddr, id, {
    receiver: account, sender: market.operator, secretHash: s.secretHash, token, amount,
  });
  if (!v.ok) throw new Error("Not safe to claim yet: " + v.reason);
  const left = (v.lockTime || 0) - Math.floor(Date.now() / 1000);
  if (left < TIMELOCKS.MIN_CLAIM_WINDOW) throw new Error(`operator leg expires too soon (${left}s)`);

  onStatus("Claiming your funds…");
  const data = HTLC.encodeReceiverSpend(id, amount, s.secret, token, market.operator);
  const h = await signSend(opChain, swapAddr, data, "0", GAS.claim, password);
  await HTLC.waitForReceipt(opChain, h);
  upsert({ id, status: "user_claimed", claimTx: h });

  onStatus("Finalizing…");
  try { await pollUntil(id, ["completed"], 180_000); } catch { /* operator claim is async; local state is already safe */ }
  upsert({ id, status: "completed" });
  onStatus("Swap complete");
}

// Refund the user's own leg after its lock expires (operator never completed).
export async function refundSwap(id: string, password: string): Promise<void> {
  const s = getLocal(id);
  if (!s) throw new Error("unknown swap");
  if (Math.floor(Date.now() / 1000) < s.userLockTime) throw new Error("Not yet refundable — wait for the lock to expire");
  const market = await fetchMarket();
  const { userChain, userAsset } = legsFor(s.side);
  const swapAddr = swapAddrFor(userChain, market);
  const token = userAsset === "USDC" ? market.usdc : HTLC.ZERO_ADDR;
  const amount = userAsset === "USDC" ? BigInt(s.amountUsdc) : BigInt(s.amountPeer);
  const h = await signSend(userChain, swapAddr, HTLC.encodeSenderRefund(id, amount, s.secretHash, token, market.operator), "0", GAS.refund, password);
  await HTLC.waitForReceipt(userChain, h);
  upsert({ id, status: "refunded", refundTx: h });
}

// On open, re-sync in-flight swaps with the operator.
export async function resumeAll(): Promise<void> {
  for (const s of loadSwaps()) {
    if (["completed", "refunded", "failed", "expired"].includes(s.status)) continue;
    try {
      const r = await api<SwapRec>(`/swap/${s.id}`);
      upsert({ id: s.id, opStatus: r.status });
    } catch { /* operator offline; keep local state */ }
  }
}
