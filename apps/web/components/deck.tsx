"use client";
import { callCostUsd, creditFee, CREDIT_TERMS, dailyCreditUsd, DEFAULT_SPREAD_BPS, type CatalogEntry } from "@inkvellum/config";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import type { Market } from "@/lib/data";
import { SAMPLE_RECEIPT } from "@/lib/sample";
import { money, VAULTS, CREDIT_POOL, VLM_TOKEN } from "@/lib/site";
import { useCopy } from "./code";
import { DeckCards, EXAMPLE_APR } from "./deck-cards";
import { Pills, Tabs } from "./ui";

const DEMOS = ["$VLM 0% Spread", "Signed Receipts", "x402 Per-Call", "Tydro Yield", "Credit Lines"] as const;
const X402_DEMO = 2;

export function Deck({ models, markets, minCharge, borrowApr }: { models: CatalogEntry[]; markets: Market[] | null; minCharge: number; borrowApr: number | null }) {
  const [demo, setDemo] = useState(X402_DEMO);
  const panels = [<Vlm key="v" models={models} />, <Receipts key="r" />, <X402 key="x" />, <Tydro key="t" models={models} markets={markets} />, <Credit key="c" />];
  return (
    <section aria-labelledby="rails" className="mt-16 md:mt-24">
      <div className="text-center">
        <h2 id="rails" className="text-[clamp(2.25rem,5vw,3.5rem)]">Three rails. Zero signup.</h2>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button type="button" className="button" onClick={() => { setDemo(X402_DEMO); document.getElementById("demo-0")?.scrollIntoView({ block: "start" }); }}>Start with x402</button>
          <Link href="/integrations" className="button-ghost">Read /integrations</Link>
        </div>
      </div>
      <DeckCards spreadBps={models[0]?.pricing.default_spread_bps ?? DEFAULT_SPREAD_BPS} minCharge={minCharge} supplyApr={markets?.find((m) => m.symbol === "USDC")?.apr ?? null} borrowApr={borrowApr} />
      <div className="mt-6 mb-3 lg:mt-10"><Tabs id="demo" label="Try each one" items={DEMOS} value={demo} onChange={setDemo} /></div>
      <div id="demo-panel" role="tabpanel" aria-labelledby={`demo-${demo}`} className="frame pad min-h-72">{panels[demo]}</div>
    </section>
  );
}

const Panel = ({ title, tag, note, children, side }: { title: string; tag?: string; note: ReactNode; children: ReactNode; side: ReactNode }) => (
  <div className="grid gap-8 md:grid-cols-2 md:gap-12">
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-3"><h3 className="text-2xl">{title}</h3>{tag && <span className="tag">{tag}</span>}</div>
      <p className="mt-2 mb-6 max-w-[52ch] text-muted">{note}</p>
      {children}
    </div>
    <div className="min-w-0 self-center" aria-live="polite">{side}</div>
  </div>
);
const Big = ({ children, label }: { children: ReactNode; label: ReactNode }) => (
  <div><p className="font-mono text-[clamp(2.5rem,6vw,4rem)] leading-none tracking-tight text-violet tabular-nums">{children}</p><p className="mt-3 text-muted">{label}</p></div>
);
const Dark = ({ children }: { children: string }) => <pre tabIndex={0} className="overflow-x-auto rounded-[22px] bg-ink p-5 font-mono text-[0.8125rem] leading-6 text-white">{children}</pre>;

const r = SAMPLE_RECEIPT;
const STEPS = [
  { name: "402 quote", text: "The agent asks. The gateway answers with an exact price and has not called the model yet.",
    code: `HTTP/1.1 402 Payment Required\n\nnetwork   ${r.network}\nasset     USDC\namount    ${r.pricing.charged_usdc}\nscheme    exact` },
  { name: "EIP-3009", text: "The agent signs a USDC transfer for that amount. It needs no ETH, and nothing moves yet.",
    code: `TransferWithAuthorization\n\nfrom      ${r.payer.slice(0, 10)}…${r.payer.slice(-4)}\nvalue     ${Number(r.pricing.charged_usdc) * 1e6}  (${r.pricing.charged_usdc} USDC)\nsent as   PAYMENT-SIGNATURE` },
  { name: "200 receipt", text: "The payment settles only once the model has answered. The answer comes with a signed receipt.",
    code: `HTTP/1.1 200 OK\n\nmodel     ${r.model}\ntokens    ${r.tokens.prompt} in, ${r.tokens.completion} out\ncharged   $${r.pricing.charged_usdc}\ntx        ${r.tx_hash!.slice(0, 10)}…${r.tx_hash!.slice(-4)}` },
] as const;

function X402() {
  const [step, setStep] = useState(0);
  const { name, text, code } = STEPS[step]!;
  return (
    <Panel title="One call, three steps" note="Sample x402 quote & receipt on Ink #57073" side={<div id="step-panel" role="tabpanel" aria-label={name}><Dark>{code}</Dark></div>}>
      <Tabs id="step" label="Payment steps" items={STEPS.map((s) => s.name)} value={step} onChange={setStep} />
      <p className="mt-5 max-w-[46ch]">{text}</p>
      <button type="button" className="button mt-5" onClick={() => setStep((step + 1) % STEPS.length)}>{step === STEPS.length - 1 ? "Start again" : "Next step"}</button>
    </Panel>
  );
}

function Tydro({ models, markets }: { models: CatalogEntry[]; markets: Market[] | null }) {
  const [deposit, setDeposit] = useState(10_000);
  const market = markets?.find((m) => m.symbol === "USDC");
  const apr = market?.apr ?? EXAMPLE_APR;
  const model = models.find((m) => m.tier === "fast") ?? models[0];
  const daily = dailyCreditUsd(deposit, apr);
  const calls = model ? Math.floor(daily / callCostUsd(model.pricing.wholesale, model.pricing.default_spread_bps)) : 0;
  return (
    <Panel title="Calls your interest would cover" tag={VAULTS.USDC ? undefined : "Post-audit"} note={VAULTS.USDC ? "Your deposit stays yours. Only the interest is spent." : "Deposits open after the vault has been independently audited. Your deposit would stay yours, and only the interest would be spent."}
      side={<Big label={<>{model?.name} calls a day from {money(daily, daily < 1 ? 4 : 2)} of interest. {market ? `Tydro pays ${(apr * 100).toFixed(2)}% on USDC right now.` : `Live Tydro rates are unavailable, so this uses an example ${(EXAMPLE_APR * 100).toFixed(2)}%.`} <Link href="/yield" className="link">See every model</Link></>}>{calls.toLocaleString("en-US")}</Big>}>
      <label htmlFor="deck-deposit" className="flex justify-between gap-4 text-sm font-semibold">Deposit <span className="font-mono">{money(deposit, 0)}</span></label>
      <input id="deck-deposit" type="range" className="range" min={500} max={50_000} step={500} value={deposit} aria-valuetext={money(deposit, 0)} onChange={(e) => setDeposit(Number(e.target.value))} />
    </Panel>
  );
}

const AMOUNTS = [5, 25, 100].map((v) => ({ value: v, label: `$${v}` }));
const TERMS = CREDIT_TERMS.map((v) => ({ value: v as number, label: `${v}d` }));
function Credit() {
  const [amount, setAmount] = useState(25);
  const [term, setTerm] = useState(7);
  const fee = Number(creditFee(BigInt(amount) * 1_000_000n, term)) / 1e6;
  return (
    <Panel title="Credit line fee" tag={CREDIT_POOL ? undefined : "Post-audit"} note="1% per 30 days, pro rata, once the inkVellum pool is audited. Borrowing through Tydro delegation is live today at its variable rate."
      side={<Big label={<>Fee, due with the loan in {term} days. You repay {money(amount + fee, 4)}. <Link href="/credit" className="link">Borrow on Tydro today</Link></>}>{money(fee, 4)}</Big>}>
      <div className="grid gap-5">
        <Pills legend="Borrow" name="deck-amount" options={AMOUNTS} value={amount} onChange={setAmount} />
        <Pills legend="Repay within" name="deck-term" options={TERMS} value={term} onChange={setTerm} />
      </div>
    </Panel>
  );
}

const SPENDS = [100, 1_000, 10_000].map((v) => ({ value: v, label: money(v, 0) }));
function Vlm({ models }: { models: CatalogEntry[] }) {
  const [spend, setSpend] = useState(1_000);
  const standard = (models[0]?.pricing.default_spread_bps ?? 0) / 10_000;
  const holder = (models[0]?.pricing.holder_spread_bps ?? 0) / 10_000;
  return (
    <Panel title="What the spread costs" tag={VLM_TOKEN ? undefined : "Not live yet"} note={VLM_TOKEN ? "Wallets holding enough $VLM pay provider rates with nothing added." : "The holder rate starts once the $VLM token is live. Until then every wallet pays the standard rate."}
      side={<Big label={`${VLM_TOKEN ? "Saved" : "Would be saved"} each month at the holder rate`}>{money(spend * (standard - holder))}</Big>}>
      <Pills legend="Model usage a month, at provider rates" name="deck-spend" options={SPENDS} value={spend} onChange={setSpend} />
      <dl className="mt-5 max-w-sm">
        {([[`Standard, ${standard * 100}%`, standard], [`$VLM holder, ${holder * 100}%`, holder]] as const).map(([label, s]) => (
          <div key={label} className="flex justify-between gap-4 border-b border-rule py-2.5"><dt className="text-muted">{label}</dt><dd className="font-mono">{money(spend * (1 + s))}</dd></div>
        ))}
      </dl>
    </Panel>
  );
}

function Receipts() {
  const { copy, label } = useCopy();
  const json = JSON.stringify(r, null, 2);
  return (
    <Panel title="Proof for every call" note="A receipt lists the model, tokens, price and payment, signed by the gateway. Change one digit and the check fails. This one is real." side={<div className="max-h-72 overflow-y-auto rounded-[22px]"><Dark>{json}</Dark></div>}>
      <div className="flex flex-wrap gap-2">
        <Link href="/verify?sample=1" className="button">Verify this receipt</Link>
        <button type="button" className="button-ghost" aria-live="polite" onClick={() => copy(json)}>{label}</button>
      </div>
    </Panel>
  );
}
