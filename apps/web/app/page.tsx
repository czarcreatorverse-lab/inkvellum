import Link from "next/link";
import { Code } from "@/components/code";
import { PricingTable } from "@/components/pricing-table";
import { getCatalog, getStats } from "@/lib/data";
import { GATEWAY_URL } from "@/lib/site";

export const revalidate = 30;

const SDK = `import { clientFromEnv } from "@vellum-ink/mcp";
const vellum = clientFromEnv(); // reads AGENT_PRIVATE_KEY and VELLUM_GATEWAY_URL=${GATEWAY_URL}
const { response, receipt } = await vellum.chat({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "Hello" }] });`;

const CURL = `curl -i ${GATEWAY_URL}/v1/chat/completions \\
  -H "Content-Type: application/json" \\
  -d '{"model":"deepseek-v4.1-flash","messages":[{"role":"user","content":"Hello"}]}'`;

export default async function Home() {
  const [catalog, stats] = await Promise.all([getCatalog(), getStats()]);
  return (
    <div className="wrap">
      <section className="py-16 md:py-28">
        <h1 className="max-w-[14ch]">Pay-per-call frontier AI on Ink.</h1>
        <p className="mt-5 font-display text-2xl text-wash md:text-3xl">Or run forever on Tydro yield.</p>
        <p className="mt-8 max-w-[56ch] text-lg">
          Your agent signs a USDC or USD₮0 payment, gets its answer, and keeps a signed receipt. There is no account, no deposit and no gas to hold.
          If a call fails, you pay nothing.
        </p>
        <div className="mt-8 flex flex-wrap items-center gap-x-7 gap-y-4">
          <Link href="/integrations" className="button">Start building</Link>
          <Link href="/yield" className="link py-2">See what yield covers</Link>
        </div>
      </section>

      <section aria-labelledby="start" className="border-t border-rule py-14">
        <h2 id="start">Three lines to a paid answer</h2>
        <div className="mt-7 grid gap-5"><Code label="TypeScript">{SDK}</Code></div>
        <p className="mt-10 mb-4 max-w-[60ch]">Or ask for a price first. Any request without a payment returns HTTP 402 with an exact quote.</p>
        <Code label="curl">{CURL}</Code>
      </section>

      <section aria-labelledby="pricing" className="border-t border-rule py-14">
        <h2 id="pricing" className="mb-10">Models and prices</h2>
        <PricingTable {...catalog} />
      </section>

      <section aria-labelledby="stats" className="border-t border-rule py-14">
        <h2 id="stats">On the record</h2>
        {stats ? (
          <dl className="mt-7 grid grid-cols-2 gap-x-6 gap-y-8 md:grid-cols-4">
            {([["Paid calls", stats.calls.toLocaleString("en-US")], ["Tokens served", stats.tokens.toLocaleString("en-US")], ["Charged", `$${Number(stats.settled_usd).toLocaleString("en-US", { maximumFractionDigits: 2 })}`], ["Paying wallets", stats.payers.toLocaleString("en-US")]] as const).map(([k, v]) => (
              <div key={k}><dt className="text-sm text-wash">{k}</dt><dd className="font-display text-4xl tabular-nums">{v}</dd></div>
            ))}
          </dl>
        ) : <p className="mt-4 text-wash">Statistics will appear when the gateway is reachable.</p>}
        <p className="mt-8">Each call behind these numbers has a receipt that <Link className="link" href="/verify">anyone can check</Link>.</p>
      </section>
    </div>
  );
}
