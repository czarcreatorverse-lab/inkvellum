"use client";
import { callCostUsd, dailyCreditUsd, PAYMENT_ASSETS, PROTOCOL_FEE_BPS, TIERS, TYPICAL_CALL, type CatalogEntry, type Tier } from "@vellum-ink/config";
import { useState } from "react";
import type { Market } from "@/lib/data";
import { money } from "@/lib/site";
import { VaultPanel } from "./vault-panel";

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
      <div className="mt-12 grid gap-10 lg:grid-cols-[20rem_1fr] lg:gap-16">
        <form className="grid content-start gap-7" onSubmit={(e) => e.preventDefault()}>
          <fieldset>
            <legend className="mb-2 text-sm font-medium">Asset</legend>
            <div className="grid grid-cols-2 border border-wash">
              {PAYMENT_ASSETS.map((a) => (
                <label key={a.symbol} className="flex min-h-12 cursor-pointer items-center justify-center font-medium has-checked:bg-ink has-checked:text-sheet has-focus-visible:outline-2 has-focus-visible:outline-offset-3 has-focus-visible:outline-violet">
                  <input type="radio" name="asset" className="sr-only" checked={symbol === a.symbol} onChange={() => setSymbol(a.symbol)} />
                  {a.symbol}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="grid gap-2 text-sm font-medium">
            Deposit
            <input className="field" inputMode="decimal" value={amount} onChange={(e) => /^\d{0,10}(\.\d{0,6})?$/.test(e.target.value) && setAmount(e.target.value)} />
          </label>
          <label className="flex min-h-11 cursor-pointer items-center gap-3">
            <input type="checkbox" className="size-5 accent-violet" checked={holder} onChange={(e) => setHolder(e.target.checked)} />
            <span>I hold $VLM <span className="text-wash">({holder ? "0%" : "8%"} spread)</span></span>
          </label>
          {market ? (
            <p className="text-sm text-wash">Tydro pays {(apr * 100).toFixed(2)}% on {symbol} right now. The rate changes with demand.</p>
          ) : (
            <label className="grid gap-2 text-sm font-medium">
              Yearly rate, %
              <input className="field" inputMode="decimal" value={manualRate} onChange={(e) => /^\d{0,2}(\.\d{0,2})?$/.test(e.target.value) && setManualRate(e.target.value)} />
              <span className="font-normal text-wash">Live Tydro rates are unavailable, so enter your own.</span>
            </label>
          )}
        </form>

        <div className="min-w-0" aria-live="polite">
          <dl className="grid gap-x-10 gap-y-6 sm:grid-cols-2">
            <div><dt className="text-sm text-wash">Yield credit per day</dt><dd className="font-display text-5xl tabular-nums text-violet md:text-6xl">{money(daily, daily < 1 ? 4 : 2)}</dd></div>
            <div><dt className="text-sm text-wash">Principal, untouched</dt><dd className="font-display text-5xl tabular-nums md:text-6xl">{money(deposit, 0)}</dd></div>
          </dl>
          {overCap && (
            <p className="mt-6 border-l-2 border-violet pl-4">
              Tydro&rsquo;s {symbol} market is close to its limit and would accept about {money(market.roomUsd!, 0)} more right now.
            </p>
          )}
          <h2 className="mt-12 mb-3">Calls covered each day</h2>
          {(Object.keys(TIERS) as Tier[]).map((tier) => {
            const rows = models.filter((m) => m.tier === tier);
            return rows.length > 0 && (
              <table key={tier} className="data mt-5">
                <caption className="pb-1 text-left font-medium">{TIERS[tier].label}</caption>
                <thead className="sr-only"><tr><th>Model</th><th>Cost per call</th><th>Calls per day</th></tr></thead>
                <tbody>
                  {rows.map((m) => {
                    const cost = callCostUsd(m.pricing.wholesale, holder ? m.pricing.holder_spread_bps : m.pricing.default_spread_bps);
                    return (
                      <tr key={m.id}>
                        <td>{m.name}</td>
                        <td className="num hidden text-wash sm:table-cell">{money(cost, 5)} each</td>
                        <td className="num w-28">{Math.floor(daily / cost).toLocaleString("en-US")}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            );
          })}
          <p className="mt-5 max-w-[62ch] text-sm text-wash">
            Each row is what the whole day&rsquo;s credit buys on that model alone, for calls of {TYPICAL_CALL.prompt.toLocaleString("en-US")} tokens in and {TYPICAL_CALL.completion} out,
            after the {PROTOCOL_FEE_BPS / 100}% protocol fee on interest.
          </p>
        </div>
      </div>
      <VaultPanel symbol={symbol} amount={amount} />
    </>
  );
}
