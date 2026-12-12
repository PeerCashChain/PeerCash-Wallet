import { useEffect, useState, useCallback } from "react";
import { MARKET } from "../lib/swap/config";
import * as Swap from "../lib/swap/flow";

type Side = "buy" | "sell";

export default function SwapTab({ address }: { address: string }) {
  const [market, setMarket] = useState<Swap.Market | null>(null);
  const [side, setSide] = useState<Side>("buy");
  const [amount, setAmount] = useState("");
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [swaps, setSwaps] = useState<Swap.SwapRec[]>([]);

  const refreshSwaps = useCallback(() => setSwaps(Swap.loadSwaps()), []);

  useEffect(() => {
    let alive = true;
    const load = () =>
      Swap.fetchMarket()
        .then((m) => alive && setMarket(m))
        .catch(() => alive && setMarket(null));
    load();
    refreshSwaps();
    Swap.resumeAll().then(refreshSwaps).catch(() => {});
    const t = setInterval(load, 15000);
    return () => { alive = false; clearInterval(t); };
  }, [refreshSwaps]);

  const price = market ? Number(side === "buy" ? market.buyPrice : market.sellPrice) : 0;
  const amt = parseFloat(amount || "0");
  const usdc = amt > 0 && price ? amt * price : 0;

  async function go() {
    setErr("");
    if (!market) return setErr("Operator offline");
    if (!(amt > 0)) return setErr("Enter an amount");
    if (!password) return setErr("Enter your wallet password to sign");
    setBusy(true);
    try {
      await Swap.startSwap({ side, amountPeer: amount, account: address, password, onStatus: setStatus });
      setAmount("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setPassword("");
      refreshSwaps();
    }
  }

  async function act(fn: () => Promise<void>) {
    setErr("");
    if (!password) return setErr("Enter your wallet password to sign");
    setBusy(true);
    try { await fn(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); setPassword(""); refreshSwaps(); }
  }

  const fmtUsdc = (a: string) => (Number(a) / 1e6).toLocaleString(undefined, { maximumFractionDigits: 4 });
  const fmtPeer = (a: string) => (Number(a) / 1e18).toLocaleString(undefined, { maximumFractionDigits: 6 });

  return (
    <div className="p-4 space-y-4 text-zinc-200">
      {/* market header */}
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">{MARKET.label}</h2>
        <span className={`text-xs ${market ? "text-emerald-400" : "text-zinc-500"}`}>
          {market ? "operator online" : "operator offline"}
        </span>
      </div>
      {market && (
        <div className="flex gap-4 text-sm">
          <div>Buy <span className="text-peer">{Number(market.buyPrice).toFixed(MARKET.priceDecimals)}</span></div>
          <div>Sell <span className="text-peer">{Number(market.sellPrice).toFixed(MARKET.priceDecimals)}</span></div>
          <div className="text-zinc-500">USDC / PEER</div>
        </div>
      )}

      {/* side toggle */}
      <div className="flex rounded-lg overflow-hidden border border-zinc-800">
        {(["buy", "sell"] as Side[]).map((s) => (
          <button
            key={s}
            onClick={() => setSide(s)}
            className={`flex-1 py-2 text-sm font-medium capitalize cursor-pointer ${
              side === s ? "bg-peer text-black" : "bg-zinc-900 text-zinc-400 hover:text-zinc-200"
            }`}
          >
            {s} PEER
          </button>
        ))}
      </div>

      {/* amount */}
      <div className="space-y-1">
        <label className="text-xs text-zinc-500">Amount (PEER)</label>
        <input
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="0.0"
          inputMode="decimal"
          className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-sm focus:border-peer outline-none"
        />
        <div className="text-xs text-zinc-500">
          {side === "buy" ? "You pay" : "You receive"}:{" "}
          <span className="text-zinc-300">{usdc ? usdc.toFixed(4) : "--"} USDC</span>
          <span className="text-zinc-600"> (on Base)</span>
        </div>
      </div>

      {/* password */}
      <input
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder="Wallet password (to sign)"
        className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-sm focus:border-peer outline-none"
      />

      <button
        onClick={go}
        disabled={busy}
        className="w-full py-2.5 rounded-lg bg-peer text-black font-semibold text-sm disabled:opacity-50 cursor-pointer"
      >
        {busy ? "Working…" : `${side === "buy" ? "Buy" : "Sell"} PEER`}
      </button>

      {status && <div className="text-xs text-zinc-400">{status}</div>}
      {err && <div className="text-xs text-red-400">{err}</div>}

      {/* swaps */}
      <div className="pt-2">
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-sm font-medium text-zinc-400">Your swaps</h3>
          <button onClick={() => Swap.resumeAll().then(refreshSwaps)} className="text-xs text-zinc-500 hover:text-zinc-300 cursor-pointer">
            Refresh
          </button>
        </div>
        {swaps.length === 0 ? (
          <div className="text-xs text-zinc-600">No swaps yet.</div>
        ) : (
          <div className="space-y-2">
            {swaps.map((s) => {
              const st = s.opStatus || s.status;
              const canClaim = st === "op_locked" && s.status !== "completed" && s.status !== "user_claimed";
              const canRefund =
                ["user_locked", "quoted"].includes(s.status) &&
                Math.floor(Date.now() / 1000) >= (s.userLockTime || Infinity);
              return (
                <div key={s.id} className="bg-zinc-900 border border-zinc-800 rounded-lg p-3 text-xs">
                  <div className="flex justify-between">
                    <span className={s.side === "buy" ? "text-emerald-400" : "text-peer"}>{s.side.toUpperCase()}</span>
                    <span className="text-zinc-500">{st.replace("_", " ")}</span>
                  </div>
                  <div className="text-zinc-400 mt-1">
                    {fmtPeer(s.amountPeer)} PEER · {fmtUsdc(s.amountUsdc)} USDC
                  </div>
                  {(canClaim || canRefund) && (
                    <div className="flex gap-2 mt-2">
                      {canClaim && (
                        <button
                          onClick={() => act(() => Swap.claimSwap(s.id, address, password, setStatus))}
                          disabled={busy}
                          className="px-3 py-1 rounded bg-peer text-black font-medium disabled:opacity-50 cursor-pointer"
                        >
                          Claim
                        </button>
                      )}
                      {canRefund && (
                        <button
                          onClick={() => act(() => Swap.refundSwap(s.id, password))}
                          disabled={busy}
                          className="px-3 py-1 rounded border border-zinc-700 text-zinc-300 disabled:opacity-50 cursor-pointer"
                        >
                          Refund
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
