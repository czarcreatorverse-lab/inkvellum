import { explorerAddress, REWARDS_PAY_TO, REWARDS_PRIZES, REWARDS_START } from "@inkvellum/config";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { PageHead } from "@/components/art";
import { TopSpenders } from "@/components/top-spenders";
import { vlmToken } from "@/lib/rewards";

const pool = REWARDS_PRIZES.reduce((t, p) => t + p.amountUsd, 0);
export const metadata: Metadata = { title: "Inference Rewards", description: `A $${pool} USDC rewards pool on Ink for the wallets that spend the most on AI calls through inkVellum.` };
export const revalidate = 60;

const PLACES = ["1st", "2nd", "3rd"];
const SKINS = ["bg-violet text-white", "bg-ink text-white", "bg-violet-tint"];

/** The standings are fetched by the browser, so that a slow node can hold up neither this page nor a build. */
export default function Rewards() {
  const started = Date.now() >= REWARDS_START * 1000;

  const rules: [string, ReactNode][] = [
    ["Pay for AI calls", <>Use inkVellum from any wallet, in USDC or USD₮0 on Ink. The <Link href="/docs" className="link">docs</Link> show how.</>],
    ["Spend the most", <>Wallets are ranked by everything they pay to inkVellum’s <a href={explorerAddress(REWARDS_PAY_TO)} className="link">payment address</a> from the start. A prepaid top-up counts when you buy it, not again when you use it.</>],
    ["Hold $VLM", vlmToken() ? "Your paying wallet must hold $VLM when we take the snapshot." : "Your paying wallet must hold $VLM when we take the snapshot. The token is not live yet, so no wallet qualifies for a reward today, but spending already counts from the start."],
  ];

  return (
    <div className="wrap">
      <PageHead title="Inference Rewards" motif="rewards">
        <p>A ${pool} USDC rewards pool for the wallets that spend the most on AI calls through inkVellum.</p>
        <p className="mt-5"><span className="tag">{started ? "Live now" : "Starts soon"}</span></p>
        <p className="mt-3 text-base">{started ? "Counting since" : "Spending counts from"} <time dateTime="2027-01-02T18:00:00Z" className="font-semibold text-ink">Saturday, January 2, 2027 at 7:00 PM WAT (18:00 UTC)</time>.</p>
      </PageHead>

      <section aria-labelledby="pool" className="mt-3">
        <h2 id="pool" className="sr-only">${pool} USDC Rewards Pool</h2>
        <ol className="grid gap-3 sm:grid-cols-3">
          {REWARDS_PRIZES.map((p, i) => (
            <li key={p.rank} className={`pad rounded-[28px] ${SKINS[i]}`}>
              <p className="font-semibold">{PLACES[i]} place</p>
              <p className="mt-6 font-mono text-5xl tracking-tight tabular-nums">${p.amountUsd}</p>
              <p className="mt-2">{p.asset} on Ink</p>
            </li>
          ))}
        </ol>
      </section>

      <TopSpenders />

      <section aria-labelledby="qualify" className="mt-16 md:mt-24">
        <h2 id="qualify">How to qualify</h2>
        <ol className="frame pad mt-6 grid gap-x-8 gap-y-6 md:grid-cols-3">
          {rules.map(([name, text], i) => <li key={name} className="border-t border-rule pt-4"><span className="font-mono text-violet" aria-hidden="true">{i + 1}</span><h3 className="mt-2">{name}</h3><p className="mt-1 text-muted">{text}</p></li>)}
        </ol>
        <p className="mt-4 max-w-[72ch] text-sm text-muted">If two wallets spend the same, the one whose last payment came first ranks higher. Wallets that belong to the inkVellum team are left out.</p>
      </section>
    </div>
  );
}
