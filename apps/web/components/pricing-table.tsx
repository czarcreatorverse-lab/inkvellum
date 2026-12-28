import { TIERS, type CatalogEntry, type Tier } from "@vellum-ink/config";
import { rate } from "@/lib/site";

export function PricingTable({ models, live, minCharge }: { models: CatalogEntry[]; live: boolean; minCharge: number }) {
  const spread = (models[0]?.pricing.default_spread_bps ?? 0) / 100;
  return (
    <>
      <div className="grid gap-12">
        {(Object.keys(TIERS) as Tier[]).map((tier) => {
          const rows = models.filter((m) => m.tier === tier);
          return (
            <section key={tier} className="grid gap-4 md:grid-cols-[13rem_1fr] md:gap-8">
              <div>
                <h3>{TIERS[tier].label}</h3>
                <p className="mt-1 text-sm text-wash">{TIERS[tier].blurb}</p>
              </div>
              {rows.length === 0 ? <p className="text-wash">Listed by the gateway once an endpoint is configured.</p> : (
                <table className="data">
                  <thead><tr><th scope="col">Model</th><th scope="col" className="num">Input</th><th scope="col" className="num">Output</th></tr></thead>
                  <tbody>
                    {rows.map((m) => (
                      <tr key={m.id}>
                        <td>
                          <span className="font-medium">{m.name}</span>
                          {!m.available && <span className="ml-2 text-sm text-wash">Not available yet</span>}
                          <span className="block font-mono text-xs text-wash">{m.id}</span>
                        </td>
                        <td className="num">{rate(m.pricing.wholesale.input)}</td>
                        <td className="num">{rate(m.pricing.wholesale.output)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          );
        })}
      </div>
      <p className="mt-6 text-sm text-wash">
        Provider rates in USD per 1M tokens. Vellum adds {spread}%, or nothing for $VLM holders. Some models cost more on very long prompts.
        {minCharge > 0 && ` A call paid from a wallet costs at least $${minCharge}, which covers its network fee. Prepaid calls have no minimum.`}
        {!live && " The gateway is unreachable, so these are the last published prices."}
      </p>
    </>
  );
}
