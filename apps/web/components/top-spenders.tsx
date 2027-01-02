"use client";
import { explorerAddress, explorerTx, type RewardEntry, type RewardsResponse } from "@inkvellum/config";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { money } from "@/lib/site";
import { Stat } from "./ui";

const POLL_MS = 60_000;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
/** In UTC, so the server and every reader see the same time. */
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" });
/** Payments under a cent still show as what they are. */
const spent = (e: RewardEntry) => (BigInt(e.totalRaw) < 10_000n ? `$${e.totalUsd}` : `$${e.totalUsdDisplay.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`);

export function TopSpenders() {
  const [data, setData] = useState<RewardsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);

  async function load(refresh: boolean) {
    if (busy.current) return;
    busy.current = true;
    setLoading(true);
    try {
      const res = await fetch(`/api/rewards${refresh ? "?refresh=1" : ""}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setData((await res.json()) as RewardsResponse);
      setFailed(false);
    } catch {
      setFailed(true); // the last standings stay on screen
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }

  useEffect(() => {
    void load(false);
    const timer = setInterval(() => { if (!document.hidden) void load(false); }, POLL_MS);
    return () => clearInterval(timer);
  }, []);

  const live = data?.status === "live";
  return (
    <section aria-labelledby="spenders" className="mt-16 md:mt-24">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 id="spenders">Top spenders</h2>
          <p className="mt-3 max-w-[62ch] text-muted">Read directly from payments on Ink. It updates every minute.</p>
        </div>
        <button type="button" className="button-ghost" disabled={loading} onClick={() => load(true)}>{loading ? "Updating…" : "Refresh"}</button>
      </div>

      {data && (
        <dl className="mt-6 grid gap-3 sm:grid-cols-3">
          <Stat label="Total spent" accent>{money(Number(data.summary.totalSpendUsd), Number(data.summary.totalSpendUsd) > 0 && Number(data.summary.totalSpendUsd) < 1 ? 4 : 2)}</Stat>
          <Stat label="Payments">{data.summary.totalCalls.toLocaleString("en-US")}</Stat>
          <Stat label="Wallets">{data.summary.uniqueWallets.toLocaleString("en-US")}</Stat>
        </dl>
      )}

      <div className="frame pad mt-3">
        {failed && <p role="status" className="mb-5 rounded-[18px] bg-violet-tint px-4 py-3">Ink could not be read just now.{data ? " These are the last figures we have." : " Try again shortly."}</p>}
        {!data && loading && !failed && <p role="status" className="py-6 text-center text-muted">Reading payments from Ink…</p>}
        {data && data.entries.length === 0 && (
          <div className="py-6 text-center">
            <h3>{live ? "No qualifying payments yet" : "Spending has not started counting yet"}</h3>
            <p className="mx-auto mt-2 max-w-[48ch] text-muted">{live ? "The first wallet to pay for a call takes the top spot." : "Wallets appear here once they pay for a call after the start."}</p>
            <Link href="/integrations" className="button mt-6">Make a paid call</Link>
          </div>
        )}
        {data && data.entries.length > 0 && (
          <>
            <table className="data">
              <thead>
                <tr>
                  <th scope="col">Rank</th><th scope="col">Wallet</th><th scope="col" className="num">Spent</th>
                  <th scope="col" className="num max-md:hidden">USDC</th><th scope="col" className="num max-md:hidden">USD₮0</th>
                  <th scope="col" className="num max-sm:hidden">Payments</th><th scope="col" className="max-sm:hidden">Last payment, UTC</th>
                  {data.vlmConfigured && <th scope="col">$VLM</th>}
                </tr>
              </thead>
              <tbody>
                {data.entries.map((e) => (
                  <tr key={e.wallet}>
                    <td className="font-mono">{e.rank}</td>
                    <td><a className="link font-mono" href={explorerAddress(e.wallet)} aria-label={`Wallet ${e.wallet}`}>{short(e.wallet)}</a></td>
                    <td className="num font-semibold">{spent(e)}</td>
                    <td className="num text-muted max-md:hidden">{e.usdcUsd}</td><td className="num text-muted max-md:hidden">{e.usdt0Usd}</td>
                    <td className="num max-sm:hidden">{e.callCount.toLocaleString("en-US")}</td>
                    <td className="whitespace-nowrap max-sm:hidden"><a className="link" href={explorerTx(e.lastTxHash)}>{when(e.lastTimestamp)}</a></td>
                    {data.vlmConfigured && <td>{e.holdsVlm === null ? "Unknown" : e.holdsVlm ? "Holds" : "Does not hold"}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
            {data.summary.uniqueWallets > data.entries.length && <p className="mt-5 text-sm text-muted">Showing the top {data.entries.length} wallets.</p>}
          </>
        )}
      </div>
    </section>
  );
}
