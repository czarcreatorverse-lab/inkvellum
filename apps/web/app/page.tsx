import Link from "next/link";
import { HeroArt } from "@/components/art";
import { CodeTabs } from "@/components/code";
import { Deck } from "@/components/deck";
import { PricingTable } from "@/components/pricing-table";
import { getBorrowApr, getCatalog, getMarkets } from "@/lib/data";
import { CURL, mcpConfig, OPENAI } from "@/lib/snippets";

export const revalidate = 30;

export default async function Home() {
  const [catalog, markets, borrowApr] = await Promise.all([getCatalog(), getMarkets(), getBorrowApr()]);
  return (
    <div className="wrap">
      <section aria-label="inkVellum" className="frame grid overflow-hidden md:min-h-[38rem] md:grid-cols-2">
        <div className="pad flex flex-col gap-10">
          <p className="max-w-[21rem] text-lg leading-snug md:self-end md:text-right">Frontier AI on Ink where agents pay per call in USDC—or run off Tydro yield.</p>
          <div className="mt-auto">
            <h1 aria-label="inkVellum" className="text-[clamp(4.25rem,10vw,8rem)] leading-[0.84]">ink<br /><span className="text-violet">Vellum.</span></h1>
            <div className="mt-8 flex flex-wrap gap-2">
              <Link href="/integrations" className="button">Start →</Link>
              <Link href="/yield" className="button-ghost">Yield</Link>
            </div>
          </div>
        </div>
        <div className="relative min-h-[24rem] bg-ink">
          <HeroArt />
        </div>
      </section>

      <Deck models={catalog.models} markets={markets} minCharge={catalog.minCharge} borrowApr={borrowApr} />

      <section id="pricing" aria-labelledby="pricing-title" className="mt-16 md:mt-24">
        <h2 id="pricing-title">Pay for the tokens, plus {(catalog.models[0]?.pricing.default_spread_bps ?? 0) / 100}%.</h2>
        <PricingTable {...catalog} />
      </section>

      <section aria-labelledby="start" className="mt-16 md:mt-24">
        <h2 id="start">Pick a client and paste.</h2>
        <p className="mt-3 mb-6 max-w-[60ch] text-muted">The curl call is free: without a payment, the gateway answers 402 with an exact quote.</p>
        <CodeTabs id="quickstart" label="Client" tabs={[{ name: "MCP · @vellum-ink/mcp", code: mcpConfig() }, { name: "OpenAI SDK", code: OPENAI }, { name: "curl", code: CURL }]} />
      </section>
    </div>
  );
}
