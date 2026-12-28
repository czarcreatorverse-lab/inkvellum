"use client";
import { type CatalogEntry, type Tier } from "@vellum-ink/config";
import { useState } from "react";
import { rate, VLM_TOKEN } from "@/lib/site";
import { useCopy } from "./code";
import { Pills } from "./ui";

type Filter = "all" | Tier;
const FILTERS: { value: Filter; label: string }[] = [{ value: "all", label: "All" }, { value: "frontier", label: "Frontier" }, { value: "fast", label: "Agent Loops" }, { value: "private", label: "Private TEE" }];

export function PricingTable({ models, live, minCharge }: { models: CatalogEntry[]; live: boolean; minCharge: number }) {
  const [plan, setPlan] = useState<"standard" | "holder">("standard");
  const [filter, setFilter] = useState<Filter>("all");
  const percent = (bps = 0) => `${bps / 100}%`;
  const first = models[0]?.pricing;
  const rows = models.filter((m) => filter === "all" || m.tier === filter);
  const price = (m: CatalogEntry, side: "input" | "output") => rate(m.pricing.wholesale[side] * (1 + (plan === "holder" ? m.pricing.holder_spread_bps : m.pricing.default_spread_bps) / 10_000));
  return (
    <div className="frame mt-8 overflow-hidden [--gutter:0.875rem] sm:[--gutter:1rem] md:[--gutter:1.5rem]">
      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 border-b border-rule px-(--gutter) py-3.5">
        <Pills legend="Tier" inline name="tier" options={FILTERS} value={filter} onChange={setFilter} />
        <Pills legend="Rate" inline ink name="plan" value={plan} onChange={setPlan} options={[{ value: "standard", label: `Standard ${percent(first?.default_spread_bps)}` }, { value: "holder", label: `$VLM Holder ${percent(first?.holder_spread_bps)}` }]} />
      </div>
      {plan === "holder" && !VLM_TOKEN && <p className="border-b border-rule bg-violet-tint px-(--gutter) py-3 text-[0.9375rem]">The holder rate is not live yet. It starts with the $VLM token, and until then every wallet pays the standard rate.</p>}
      {rows.length === 0 ? <p className="px-(--gutter) py-8 text-muted">No private models yet. They appear here once a TEE endpoint is connected.</p> : (
        <table className="data data-panel">
          <thead><tr><th scope="col">Model</th><th scope="col" className="max-md:hidden">Tier</th><th scope="col" className="num">Input</th><th scope="col" className="num">Output</th></tr></thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.id}>
                <td>
                  <span className="mr-2 text-[0.96875rem] font-semibold tracking-tight">{m.name}</span>{!m.available && <span className="tag">Not available yet</span>}
                  <ModelId id={m.id} />
                </td>
                <td className="text-[0.9375rem] text-muted max-md:hidden">{FILTERS.find((f) => f.value === m.tier)?.label}</td>
                <td className="num">{price(m, "input")}</td>
                <td className="num">{price(m, "output")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="border-t border-rule bg-[#fbfafd] px-(--gutter) py-4 text-sm text-muted">
        USD per 1M tokens, spread included. Some models cost more on very long prompts.
        {minCharge > 0 && ` A call paid from a wallet costs at least $${minCharge}, which covers its network fee.`}
        {!live && " Live prices are unavailable, so these are the last published ones."}
      </p>
    </div>
  );
}

function ModelId({ id }: { id: string }) {
  const { copy, label } = useCopy();
  return (
    <button type="button" onClick={() => copy(id)} aria-label={`Copy model ID ${id}`} className="group flex min-h-8 flex-wrap items-center gap-x-2 text-left font-mono text-[0.8125rem] text-muted hover:text-violet">
      {id}<span aria-live="polite" className="font-medium text-violet">{label}</span>
    </button>
  );
}
