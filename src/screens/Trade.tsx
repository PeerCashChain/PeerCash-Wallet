import { useCallback, useEffect, useState } from "react";
import * as kdf from "../lib/dex/kdf";

type Tab = "market" | "limit";
interface Order {
  uuid: string; base?: string; rel?: string;
  price?: unknown; max_base_vol?: unknown; base_max_volume?: unknown; available_amount?: unknown;
}

// KDF amounts come back as decimal strings, numbers, or rational objects
// ({numer,denom} / {decimal}); coerce any of them to a display number.
function amt(v: unknown): number {
  if (v == null) return NaN;
  if (typeof v === "number") return v;
  if (typeof v === "string") return Number(v);
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.decimal === "string") return Number(o.decimal);
    if (o.numer != null && o.denom != null) return Number(o.numer) / Number(o.denom);
  }
  return NaN;
}
const fmt = (n: number, d = 6) => (Number.isFinite(n) ? String(Number(n.toFixed(d))) : "?");

export default function TradeTab({ address: _address }: { address: string }) {
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pw, setPw] = useState("");
  const [pairIdx, setPairIdx] = useState(0);
  const [book, setBook] = useState<kdf.Book>({ asks: [], bids: [] });
  const [orders, setOrders] = useState<Order[]>([]);
  const [swaps, setSwaps] = useState<Record<string, unknown>[]>([]);
  const [tab, setTab] = useState<Tab>("market");
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [price, setPrice] = useState("");
  const [volume, setVolume] = useState("");
  const [status, setStatus] = useState("");
  const [err, setErr] = useState("");

  const pair = kdf.PAIRS[pairIdx];
  const bl = pair.baseLabel;   // clean display ticker for the base (PEER)
  const rl = pair.relLabel;    // clean display ticker for the rel (USDC, not USDC-BASE)
  const vol = (o: kdf.BookOrder) => o.base_max_volume || o.maxvolume || "0";
  const bestAsk = book.asks.length ? Math.min(...book.asks.map((a) => Number(a.price))) : 0;
  const bestBid = book.bids.length ? Math.max(...book.bids.map((b) => Number(b.price))) : 0;

  const refresh = useCallback(async () => {
    try {
      const b = await kdf.orderbook(pair.base, pair.rel);
      setBook({ asks: b.asks || [], bids: b.bids || [] });
    } catch { /* engine offline */ }
    try {
      const o = await kdf.myOrders();
      const mk = (o?.result?.maker_orders || {}) as Record<string, Order>;
      setOrders(Object.entries(mk).map(([uuid, v]) => ({ ...v, uuid })));
    } catch { /* ignore */ }
    try {
      const s = await kdf.recentSwaps(15);
      setSwaps((s?.result?.swaps as Record<string, unknown>[]) || []);
    } catch { /* ignore */ }
  }, [pair.base, pair.rel]);

  const enablePair = useCallback(async () => {
    const em = (e: unknown) => (e instanceof Error ? e.message : String(e));
    const fails: string[] = [];
    try { await kdf.ensureEnabled("PEER"); } catch (e) { fails.push("PEER: " + em(e)); }
    try { await kdf.ensureEnabled(pair.rel); } catch (e) { fails.push(rl + ": " + em(e)); }
    if (fails.length) setErr("Coin activation failed - " + fails.join("  |  "));
    else setErr("");
  }, [pair.rel, rl]);

  useEffect(() => {
    let alive = true;
    kdf.engineRunning().then(async (r) => {
      if (!alive) return;
      setRunning(r);
      if (r) { await enablePair(); refresh(); }
    }).catch(() => {});
    return () => { alive = false; };
  }, [enablePair, refresh]);

  useEffect(() => {
    if (!running) return;
    refresh();
    const t = setInterval(refresh, 8000);
    return () => clearInterval(t);
  }, [running, refresh]);

  async function start() {
    setErr("");
    if (!pw) return setErr("Enter your wallet password to start the DEX engine.");
    setBusy(true); setStatus("Starting DEX engine…");
    try {
      await kdf.startEngine(pw);
      let up = false;
      for (let i = 0; i < 20 && !up; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        up = await kdf.engineRunning();
      }
      if (!up) throw new Error("engine did not come up");
      setRunning(true);
      setStatus("Activating coins…");
      await enablePair();
      setStatus("");
      refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); setPw(""); }
  }

  async function stop() {
    await kdf.stopEngine().catch(() => {});
    setRunning(false); setBook({ asks: [], bids: [] }); setOrders([]);
  }

  async function changePair(i: number) {
    setPairIdx(i);
    if (running) await kdf.ensureEnabled(kdf.PAIRS[i].rel).catch(() => {});
  }

  async function act(fn: () => Promise<unknown>, ok: string) {
    setErr(""); setStatus("");
    setBusy(true);
    try { await fn(); setStatus(ok); setVolume(""); refresh(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  function doLimit() {
    const P = Number(price), V = Number(volume);   // P = USDC per PEER, V = PEER qty
    if (!(P > 0 && V > 0)) return setErr("Enter price and volume.");
    const s = (x: number) => String(Number(x.toPrecision(12)));  // trim float noise
    if (side === "sell") {
      // SELL V PEER for USDC at P: maker sells base(PEER) for rel(USDC), price = USDC/PEER.
      act(() => kdf.setprice(pair.base, pair.rel, s(P), s(V)), "Limit sell posted.");
    } else {
      // BUY V PEER at P USDC each: maker SELLS (P*V) USDC for PEER, price = PEER per USDC = 1/P.
      act(() => kdf.setprice(pair.rel, pair.base, s(1 / P), s(P * V)), "Limit buy posted.");
    }
  }
  function doMarket() {
    if (!(Number(volume) > 0)) return setErr("Enter an amount (PEER).");
    const px = side === "buy" ? bestAsk : bestBid;
    if (!(px > 0)) return setErr(`No ${side === "buy" ? "asks" : "bids"} on the book to take.`);
    act(
      () => (side === "buy" ? kdf.buy : kdf.sell)(pair.base, pair.rel, String(px), volume),
      `Market ${side} submitted — watch Swaps below.`,
    );
  }

  // ── not running: start panel ──────────────────────────────────────────────
  if (!running) {
    return (
      <div className="p-4 space-y-4 text-zinc-200">
        <h2 className="text-lg font-semibold">DEX — P2P order book</h2>
        <p className="text-sm text-zinc-400">
          Trade PEER peer-to-peer via atomic swaps (Komodo engine). Post limit orders or take
          resting ones — non-custodial, your keys never leave this device. The engine runs
          locally and must stay open while your orders are live.
        </p>
        <input
          type="password" value={pw} onChange={(e) => setPw(e.target.value)}
          placeholder="Wallet password (to start the engine)"
          className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-sm focus:border-peer outline-none"
        />
        <button onClick={start} disabled={busy}
          className="w-full py-2.5 rounded-lg bg-peer text-black font-semibold text-sm disabled:opacity-50 cursor-pointer">
          {busy ? (status || "Starting…") : "Start DEX engine"}
        </button>
        {err && <div className="text-xs text-red-400">{err}</div>}
        <div className="text-xs text-zinc-600 pt-2">
          Looking for instant PEER↔USDC? Use the web venue at swap.peercash.io (operator liquidity).
        </div>
      </div>
    );
  }

  // ── running: trade UI ─────────────────────────────────────────────────────
  return (
    <div className="p-4 space-y-4 text-zinc-200">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">DEX</h2>
        <button onClick={stop} className="text-xs text-zinc-500 hover:text-zinc-300 cursor-pointer">Stop engine</button>
      </div>

      {/* pair selector */}
      <div className="flex gap-2">
        {kdf.PAIRS.map((p, i) => (
          <button key={p.label} onClick={() => changePair(i)}
            className={`px-3 py-1.5 rounded-lg text-sm cursor-pointer ${i === pairIdx ? "bg-peer text-black" : "bg-zinc-900 text-zinc-400"}`}>
            {p.label}
          </button>
        ))}
      </div>

      <div className="text-[11px] text-zinc-500 bg-zinc-900/60 border border-zinc-800 rounded px-2 py-1.5">
        Trading {bl}/{rl} settles across two chains, so you need a little <span className="text-zinc-300">ETH on Base</span> for
        gas (claiming USDC) plus the asset you're selling. Orders won't post without it.
      </div>

      {/* order book */}
      <div className="grid grid-cols-2 gap-3 text-xs">
        <div>
          <div className="text-zinc-500 mb-1">Asks (sell {bl})</div>
          {book.asks.slice(0, 6).map((a, i) => (
            <div key={i} className="flex justify-between"><span className="text-red-400">{Number(a.price).toPrecision(5)}</span><span className="text-zinc-500">{Number(vol(a)).toFixed(3)}</span></div>
          ))}
          {!book.asks.length && <div className="text-zinc-600">—</div>}
        </div>
        <div>
          <div className="text-zinc-500 mb-1">Bids (buy {bl})</div>
          {book.bids.slice(0, 6).map((b, i) => (
            <div key={i} className="flex justify-between"><span className="text-emerald-400">{Number(b.price).toPrecision(5)}</span><span className="text-zinc-500">{Number(vol(b)).toFixed(3)}</span></div>
          ))}
          {!book.bids.length && <div className="text-zinc-600">—</div>}
        </div>
      </div>

      {/* trade panel */}
      <div className="flex rounded-lg overflow-hidden border border-zinc-800">
        {(["market", "limit"] as Tab[]).map((t) => (
          <button key={t} onClick={() => setTab(t)}
            className={`flex-1 py-2 text-sm font-medium capitalize cursor-pointer ${tab === t ? "bg-zinc-800 text-white" : "bg-zinc-900 text-zinc-500"}`}>
            {t}
          </button>
        ))}
      </div>

      {tab === "market" ? (
        <div className="space-y-2">
          <div className="flex rounded-lg overflow-hidden border border-zinc-800">
            {(["buy", "sell"] as const).map((s) => (
              <button key={s} onClick={() => setSide(s)}
                className={`flex-1 py-2 text-sm capitalize cursor-pointer ${side === s ? "bg-peer text-black" : "bg-zinc-900 text-zinc-400"}`}>
                {s} {bl}
              </button>
            ))}
          </div>
          <input value={volume} onChange={(e) => setVolume(e.target.value)} inputMode="decimal"
            placeholder={`Amount (${bl})`}
            className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-sm focus:border-peer outline-none" />
          <div className="text-xs text-zinc-500">
            Takes the best {side === "buy" ? "ask" : "bid"}: {(side === "buy" ? bestAsk : bestBid) || "--"} {rl}/{bl}
          </div>
          <button onClick={doMarket} disabled={busy}
            className="w-full py-2.5 rounded-lg bg-peer text-black font-semibold text-sm disabled:opacity-50 cursor-pointer">
            {busy ? "Working…" : `Market ${side}`}
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex rounded-lg overflow-hidden border border-zinc-800">
            {(["buy", "sell"] as const).map((s) => (
              <button key={s} onClick={() => setSide(s)}
                className={`flex-1 py-2 text-sm capitalize cursor-pointer ${side === s ? "bg-peer text-black" : "bg-zinc-900 text-zinc-400"}`}>
                {s} {bl}
              </button>
            ))}
          </div>
          <div className="text-xs text-zinc-500">
            Post a resting {side} of {bl} at your price{side === "buy" ? ` (you pay ${rl})` : ""}.
          </div>
          <input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal"
            placeholder={`Price (${rl} per ${bl})`}
            className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-sm focus:border-peer outline-none" />
          <input value={volume} onChange={(e) => setVolume(e.target.value)} inputMode="decimal"
            placeholder={`Amount (${bl})`}
            className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-sm focus:border-peer outline-none" />
          {Number(price) > 0 && Number(volume) > 0 && (
            <div className="text-xs text-zinc-500">
              {side === "buy" ? "You pay" : "You receive"} ~{fmt(Number(price) * Number(volume), 2)} {rl}
            </div>
          )}
          <button onClick={doLimit} disabled={busy}
            className="w-full py-2.5 rounded-lg bg-peer text-black font-semibold text-sm disabled:opacity-50 cursor-pointer">
            {busy ? "Working…" : `Post limit ${side}`}
          </button>
        </div>
      )}

      {status && <div className="text-xs text-zinc-400">{status}</div>}
      {err && <div className="text-xs text-red-400">{err}</div>}

      {/* open orders */}
      <div>
        <h3 className="text-sm font-medium text-zinc-400 mb-1">Open orders</h3>
        {orders.length === 0 ? <div className="text-xs text-zinc-600">None.</div> : (
          <div className="space-y-1">
            {orders.map((o) => {
              // Normalize to PEER terms. A SELL-PEER order has base=PEER; a BUY-PEER order
              // is stored as a maker sell of USDC for PEER (base=USDC-BASE, rel=PEER).
              const qty = amt(o.max_base_vol ?? o.base_max_volume ?? o.available_amount);
              const px = amt(o.price);
              const isSell = o.base === "PEER";
              const peerQty = isSell ? qty : qty * px;            // PEER amount
              const usdcPx = isSell ? px : (px > 0 ? 1 / px : NaN); // USDC per PEER
              const usdcTot = isSell ? qty * px : qty;            // total USDC
              return (
                <div key={o.uuid} className="flex justify-between items-center gap-2 bg-zinc-900 border border-zinc-800 rounded px-2 py-1.5 text-xs">
                  <div className="min-w-0">
                    <div className="text-zinc-300">
                      <span className={`font-medium ${isSell ? "text-red-400" : "text-emerald-400"}`}>{isSell ? "SELL" : "BUY"}</span>
                      {" "}{fmt(peerQty)} PEER<span className="text-zinc-500"> @ </span>{fmt(usdcPx)} USDC
                      {Number.isFinite(usdcTot) && <span className="text-zinc-500"> = {fmt(usdcTot, 2)} USDC</span>}
                    </div>
                    <div className="text-zinc-600 text-[10px] font-mono truncate">{o.uuid}</div>
                  </div>
                  <button onClick={() => kdf.cancelOrder(o.uuid).then(refresh)} className="text-red-400 hover:text-red-300 cursor-pointer shrink-0">cancel</button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* recent swaps */}
      <div>
        <h3 className="text-sm font-medium text-zinc-400 mb-1">Recent swaps</h3>
        {swaps.length === 0 ? <div className="text-xs text-zinc-600">None yet.</div> : (
          <div className="space-y-1">
            {swaps.slice(0, 8).map((s, i) => (
              <div key={(s.uuid as string) || i} className="bg-zinc-900 border border-zinc-800 rounded px-2 py-1 text-xs text-zinc-400">
                {(s.type as string) || "swap"} · {(s.my_coin as string) || ""} {(s.other_coin ? "→ " + (s.other_coin as string) : "")} · <span className="text-zinc-500">{(s.events_len as string) ?? ""}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
