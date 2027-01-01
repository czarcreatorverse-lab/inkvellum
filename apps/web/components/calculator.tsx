"use client";
import { callCostUsd, dailyCreditUsd, PAYMENT_ASSETS, PROTOCOL_FEE_BPS, TIERS, TYPICAL_CALL, type CatalogEntry, type Tier } from "@inkvellum/config";
import { useState } from "react";
import type { Market } from "@/lib/data";
import { money, VAULTS, VLM_TOKEN } from "@/lib/site";
import { Pills, Stat } from "./ui";
import { VaultPanel } from "./vault-panel";

const QUICK = [1_000, 10_000, 50_000, 100_000].map((v) => ({ value: String(v), label: `$${v / 1_000}k` }));

export function Calculator({ models, markets }: { models: CatalogEntry[]; markets: Market[] | null }) {
  const [symbol, setSymbol] = useState<string>("USDC");
  const [amount, setAmount] = useState("10000");
  const [holder, setHolder] = useState(false);
  const [manualRate, setManualRate] = useState("3");

  const market = markets?.find((m) => m.symbol === symbol);
  const apr = market?.apr ?? Math.max(0, Number(manualRate) || 0) / 100;
  const deposit = Math.max(0, Number(amount) || 0);
  const daily = dailyCreditUsd(deposit, apr);
  const overCap = market?.roomUsd != null && deposit > market.roomUsd;

  return (
    <>
      <div className="mt-3 grid gap-3 lg:grid-cols-[24.5rem_minmax(0,1fr)]">
        <form className="frame pad flex flex-col gap-7" onSubmit={(e) => e.preventDefault()}>
          <div>
            <Pills legend="Asset" name="asset" options={PAYMENT_ASSETS.map((a) => ({ value: a.symbol as string, label: a.symbol }))} value={symbol} onChange={setSymbol} />
            {market?.full && <p className="mt-3 rounded-[18px] bg-violet-tint px-4 py-3 text-sm">Tydro’s {symbol} market is at or near its supply cap, so new deposits are likely to fail.{symbol !== "USDC" && " We recommend USDC for the v1.5 launch."}</p>}
          </div>
          <div className="grid gap-3">
            <label htmlFor="deposit" className="text-sm font-semibold">Deposit, in dollars</label>
            <input id="deposit" className="field" inputMode="decimal" value={amount} onChange={(e) => /^\d{0,10}(\.\d{0,6})?$/.test(e.target.value) && setAmount(e.target.value)} />
            <input type="range" className="range" aria-label="Deposit" min={0} max={100_000} step={500} value={Math.min(deposit, 100_000)} aria-valuetext={money(deposit, 0)} onChange={(e) => setAmount(e.target.value)} />
            <Pills legend="Quick amounts" hideLegend name="quick" options={QUICK} value={amount} onChange={setAmount} />
          </div>
          <Pills legend="Spread" name="spread" options={[{ value: "standard", label: "Standard 8%" }, { value: "holder", label: "$VLM 0%" }]} value={holder ? "holder" : "standard"} onChange={(v) => setHolder(v === "holder")} />
          {holder && !VLM_TOKEN && <p className="-mt-4 text-sm">The holder rate is not live yet. It starts with the $VLM token.</p>}
          {!market && (
            <label className="grid gap-2 text-sm font-semibold">
              Yearly rate, %
              <input className="field" inputMode="decimal" value={manualRate} onChange={(e) => /^\d{0,2}(\.\d{0,2})?$/.test(e.target.value) && setManualRate(e.target.value)} />
              <span className="font-normal text-muted">Live Tydro rates are unavailable, so enter your own.</span>
            </label>
          )}
          <section aria-labelledby="market" className="mt-auto rounded-[22px] bg-ink p-5 text-white">
            <h2 id="market" className="text-base tracking-tight">Live Tydro Market</h2>
            <dl className="mt-3 text-sm">
              {([[`${symbol} yearly rate`, market ? `${(apr * 100).toFixed(2)}%` : "Unavailable"], ["Protocol fee, on interest only", `${PROTOCOL_FEE_BPS / 100}%`], ["Principal withdrawable", "100%"]] as const).map(([k, v]) => (
                <div key={k} className="flex items-baseline justify-between gap-4 border-t border-white/15 py-2.5"><dt>{k}</dt><dd className="font-mono text-base">{v}</dd></div>
              ))}
            </dl>
            <p className="mt-2 text-[0.8125rem] leading-5 text-white/75">The rate changes with demand. Withdrawals need Tydro to have funds available.{!VAULTS[symbol] && " Deposits open after the audit."}</p>
          </section>
        </form>

        <div className="grid min-w-0 content-start gap-3" aria-live="polite">
          <dl className="grid gap-3 sm:grid-cols-3">
            <Stat label="Yield credit a day" accent>{money(daily, daily < 1 ? 4 : 2)}</Stat>
            <Stat label="Yield credit a year">{money(daily * 365)}</Stat>
            <Stat label="Principal, untouched">{money(deposit, 0)}</Stat>
          </dl>
          {overCap && !market.full && (
            <p className="rounded-[18px] bg-violet-tint px-5 py-4">Tydro would accept about {money(market.roomUsd!, 0)} more {symbol} right now, which is less than this deposit.</p>
          )}
          <div className="frame pad">
          <h2>Calls covered each day</h2>
          {(Object.keys(TIERS) as Tier[]).map((tier) => {
            const rows = models.filter((m) => m.tier === tier && m.available);
            return rows.length > 0 && (
              <table key={tier} className="data mt-5">
                <caption className="pt-3 text-left font-semibold">{TIERS[tier].label}</caption>
                <thead className="sr-only"><tr><th>Model</th><th>Cost per call</th><th>Calls per day</th></tr></thead>
                <tbody>
                  {rows.map((m) => {
                    const cost = callCostUsd(m.pricing.wholesale, holder ? m.pricing.holder_spread_bps : m.pricing.default_spread_bps);
                    return (
                      <tr key={m.id}>
                        <td>{m.name}</td>
                        <td className="num hidden text-muted sm:table-cell">{money(cost, 5)} each</td>
                        <td className="num w-28">{Math.floor(daily / cost).toLocaleString("en-US")}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            );
          })}
          <p className="mt-5 max-w-[62ch] text-sm text-muted">
            Each row is what the whole day&rsquo;s credit buys on that model alone, for calls of {TYPICAL_CALL.prompt.toLocaleString("en-US")} tokens in and {TYPICAL_CALL.completion} out,
            after the {PROTOCOL_FEE_BPS / 100}% protocol fee on interest.
          </p>
          </div>
        </div>
      </div>
      <VaultPanel symbol={symbol} amount={amount} />
    </>
  );
}
