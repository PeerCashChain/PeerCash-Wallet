// Atomic-swap HTLC helpers (ported from peercash-cex/swap.js) for the wallet.
// Key difference vs the web client: writes are NOT sent via a signer-connected
// ethers.Contract. The wallet has no injected signer — it ABI-ENCODES the call
// here and signs+broadcasts through the Rust backend (swap_sign_send). Reads use
// read-only JsonRpcProviders straight to the public RPCs.
//
// Secret scheme (must match EtomicSwapFlat.sol):
//   secret      = 32 random bytes
//   secretHash  = ripemd160(sha256(secret))                              (bytes20)
//   paymentHash = ripemd160(abiPacked(receiver, sender, secretHash, token, amount))
// token == address(0) for a native-coin (PEER) leg, else the ERC20 addr.

import { ethers } from "ethers";
import { ETOMIC_SWAP_ABI, ERC20_ABI } from "./abi";
import { CHAINS, type ChainKey } from "./config";

export const ZERO_ADDR = "0x0000000000000000000000000000000000000000";

const swapIface = new ethers.Interface(ETOMIC_SWAP_ABI);
const erc20Iface = new ethers.Interface(ERC20_ABI);

const providers: Record<ChainKey, ethers.JsonRpcProvider> = {
  peercash: new ethers.JsonRpcProvider(CHAINS.peercash.rpcUrl),
  base: new ethers.JsonRpcProvider(CHAINS.base.rpcUrl),
};
export const roProvider = (chain: ChainKey) => providers[chain];

// --- crypto ---------------------------------------------------------------
export const randomSecret = () => ethers.hexlify(ethers.randomBytes(32));
export const newSwapId = () => ethers.hexlify(ethers.randomBytes(32));
export const secretHashOf = (secretHex: string) => ethers.ripemd160(ethers.sha256(secretHex));
export const lockTimeFromNow = (seconds: number) =>
  Math.floor(Date.now() / 1000) + Math.floor(seconds);

export interface PaymentParams {
  receiver: string;
  sender: string;
  secretHash: string;
  token?: string;
  amount: bigint;
}

export function computePaymentHash(p: PaymentParams): string {
  const packed = ethers.solidityPacked(
    ["address", "address", "bytes20", "address", "uint256"],
    [p.receiver, p.sender, p.secretHash, p.token || ZERO_ADDR, p.amount],
  );
  return ethers.ripemd160(packed);
}

// --- calldata encoders (signed+broadcast by the backend) ------------------
export const encodeEthPayment = (id: string, receiver: string, secretHash: string, lockTime: number) =>
  swapIface.encodeFunctionData("ethPayment", [id, receiver, secretHash, lockTime]);

export const encodeErc20Payment = (
  id: string, amount: bigint, token: string, receiver: string, secretHash: string, lockTime: number,
) => swapIface.encodeFunctionData("erc20Payment", [id, amount, token, receiver, secretHash, lockTime]);

export const encodeReceiverSpend = (id: string, amount: bigint, secret: string, token: string, sender: string) =>
  swapIface.encodeFunctionData("receiverSpend", [id, amount, secret, token || ZERO_ADDR, sender]);

export const encodeSenderRefund = (id: string, amount: bigint, secretHash: string, token: string, receiver: string) =>
  swapIface.encodeFunctionData("senderRefund", [id, amount, secretHash, token || ZERO_ADDR, receiver]);

export const encodeApprove = (spender: string, amount: bigint) =>
  erc20Iface.encodeFunctionData("approve", [spender, amount]);

// --- reads ----------------------------------------------------------------
export async function readPayment(chain: ChainKey, swapAddr: string, id: string) {
  const c = new ethers.Contract(swapAddr, ETOMIC_SWAP_ABI, providers[chain]);
  const p = await c.payments(id);
  return { paymentHash: p.paymentHash as string, lockTime: Number(p.lockTime), state: Number(p.state) };
}

// Verify an on-chain payment matches the expected leg AND is still PaymentSent.
export async function verifyPayment(
  chain: ChainKey, swapAddr: string, id: string, expected: PaymentParams,
): Promise<{ ok: boolean; reason?: string; lockTime?: number }> {
  const p = await readPayment(chain, swapAddr, id);
  if (p.state !== 1) return { ok: false, reason: `state ${p.state} (want PaymentSent)` };
  const want = computePaymentHash(expected);
  if (p.paymentHash.toLowerCase() !== want.toLowerCase())
    return { ok: false, reason: "paymentHash mismatch (params differ)" };
  return { ok: true, lockTime: p.lockTime };
}

export async function allowance(chain: ChainKey, token: string, owner: string, spender: string): Promise<bigint> {
  const c = new ethers.Contract(token, ERC20_ABI, providers[chain]);
  return (await c.allowance(owner, spender)) as bigint;
}

// Poll for a tx receipt; resolves true on success, false on revert.
export async function waitForReceipt(chain: ChainKey, hash: string, timeoutMs = 180000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const r = await providers[chain].getTransactionReceipt(hash).catch(() => null);
    if (r) return r.status === 1;
    await new Promise((res) => setTimeout(res, 3000));
  }
  throw new Error("timed out waiting for tx " + hash);
}
