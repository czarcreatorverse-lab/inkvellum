"use client";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { SAMPLE_RECEIPT } from "@/lib/sample";
import { money, VLM_TOKEN } from "@/lib/site";
import { VellumMark } from "./VellumMark";

export interface DeckFigures { spreadBps: number; minCharge: number; /** Null when Ink cannot be read. */ supplyApr: number | null; borrowApr: number | null }
/** Shown, and marked as an example, when Tydro's live rate is unavailable. */
export const EXAMPLE_APR = 0.0341;
const percent = (n: number) => `${(n * 100).toFixed(2)}%`;
const CENTER = 2;

const Label = ({ children }: { children: ReactNode }) => <span className="font-mono text-[0.71875rem] font-medium tracking-[0.08em] whitespace-nowrap uppercase opacity-70">{children}</span>;
const Metric = ({ children, label }: { children: ReactNode; label: string }) => (
  <div><p className="text-[2rem] leading-none font-semibold tracking-[-0.03em] whitespace-nowrap tabular-nums xl:text-4xl">{children}</p><p className="mt-2.5 font-mono text-xs opacity-70">{label}</p></div>
);
const Icon = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-violet" aria-hidden="true">{children}</svg>
);

interface Card { title: string; line: string; href: string; live?: boolean; top: ReactNode; middle: ReactNode }

const cards = ({ spreadBps, minCharge, supplyApr, borrowApr }: DeckFigures): Card[] => [
  {
    title: "$VLM 0% Spread", line: VLM_TOKEN ? "At-cost frontier models" : "At cost, once $VLM is live", href: "/#pricing",
    top: <><Label>01 · Seat</Label><VellumMark size={18} variant="light-bg" /></>,
    middle: <><Metric label="router markup">0.00%</Metric><p className="tag mt-4">{spreadBps / 100}% std → 0% $VLM</p></>,
  },
  {
    title: "Signed Receipts", line: "Every call provable onchain", href: "/verify",
    top: <><Label>02 · EIP-191</Label><Icon><path d="M12 3l2.4 1.8 3-.1.8 2.9 2.5 1.7-1 2.7 1 2.7-2.5 1.7-.8 2.9-3-.1L12 21l-2.4-1.8-3 .1-.8-2.9-2.5-1.7 1-2.7-1-2.7 2.5-1.7.8-2.9 3 .1z" /><path d="M8.8 12.2l2.2 2.2 4.2-4.4" /></Icon></>,
    middle: (
      <div className="rounded-md border border-rule bg-bg p-3 font-mono text-[0.6875rem] leading-5 whitespace-nowrap">
        <p>tx: {SAMPLE_RECEIPT.tx_hash!.slice(0, 6)}…{SAMPLE_RECEIPT.tx_hash!.slice(-4)}</p>
        <p>ink #57073 · {money(Number(SAMPLE_RECEIPT.pricing.charged_usdc), 3)}</p>
        <p className="mt-2 border-t border-rule pt-2 font-medium text-violet">VERIFIED ✓</p>
      </div>
    ),
  },
  {
    title: "x402 Per-Call", line: "No keys, no prepaid balance", href: "/integrations", live: true,
    top: <><Label>03 · Live</Label><span className="tag tag-dark">HTTP 402</span></>,
    middle: <><Metric label="smallest charge">{money(minCharge, 3)}<span className="text-base tracking-tight text-violet-soft"> / call</span></Metric><p className="tag tag-dark mt-4">POST /v1/chat → USDC</p></>,
  },
  {
    title: "Tydro Yield", line: "Principal stays in Tydro", href: "/yield",
    top: <><Label>04 · Aave v3</Label><Icon><path d="M3 17l6-6 4 4 8-8" /><path d="M15 7h6v6" /></Icon></>,
    middle: (
      <>
        <Metric label={supplyApr === null ? "USDC APR, example" : "USDC APR"}>{percent(supplyApr ?? EXAMPLE_APR)}</Metric>
        <svg viewBox="0 0 180 48" className="mt-4 w-full text-violet" fill="none" aria-hidden="true">
          <path d="M2 44C22 43 30 36 48 37s26-9 44-10 24 1 40-8 26-8 42-13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /><circle cx="174" cy="6" r="3.5" fill="currentColor" />
        </svg>
      </>
    ),
  },
  {
    title: "Credit Lines", line: "Auto-borrow on HTTP 402", href: "/credit",
    top: <><Label>05 · Audited</Label><Icon><path d="M12 3l7.5 3v5.5c0 4.4-3 7.8-7.5 9.5-4.5-1.7-7.5-5.1-7.5-9.5V6z" /><path d="M9 12l2.2 2.2 4-4.2" /></Icon></>,
    middle: (
      <>
        <Metric label="example limit">$500</Metric>
        <div className="mt-4 h-1 bg-ink/10" aria-hidden="true"><div className="h-full w-[72%] bg-violet" /></div>
        <p className="mt-2.5 font-mono text-[0.625rem] whitespace-nowrap text-muted">Tydro Aave v3 · {borrowApr === null ? "variable" : `${percent(borrowApr)} APR`}</p>
      </>
    ),
  },
];

/** Five linked cards: one ruled row on wide screens, a swipeable rail with dots below that. */
export function DeckCards(figures: DeckFigures) {
  const rail = useRef<HTMLUListElement>(null);
  const [shown, setShown] = useState(CENTER);
  const list = cards(figures);
  const rest = (el: HTMLElement, i: number) => {
    const card = el.children[i] as HTMLElement;
    return Math.min(el.scrollWidth - el.clientWidth, Math.max(0, card.offsetLeft - (el.clientWidth - card.offsetWidth) / 2));
  };
  const go = (i: number, behavior: ScrollBehavior) => { rail.current?.scrollTo({ left: rest(rail.current, i), behavior }); };
  useEffect(() => { go(CENTER, "instant"); }, []); // the rail opens on the live card
  const scrolled = () => {
    const el = rail.current!;
    const off = list.map((_, i) => Math.abs(rest(el, i) - el.scrollLeft));
    setShown(off.indexOf(Math.min(...off)));
  };
  return (
    <>
      <ul ref={rail} className="deck" aria-label="What Vellum Ink offers" onScroll={scrolled}>
        {list.map(({ title, line, href, live, top, middle }) => (
          <li key={title} className="deck-slot">
            <Link href={href} className={`deck-card ${live ? "deck-card-live" : ""}`}>
              <div className="flex min-h-6 items-center justify-between gap-2">{top}</div>
              <div className="mt-7">{middle}</div>
              <div className="mt-auto"><h3 className="flex items-baseline justify-between gap-2 max-xl:text-base">{title}<span aria-hidden="true" className="font-mono text-xs font-normal opacity-60">→</span></h3><p className="mt-1 text-[0.8125rem] leading-snug opacity-75">{line}</p></div>
            </Link>
          </li>
        ))}
      </ul>
      <div role="group" aria-label="Jump to a card" className="relative flex justify-center lg:hidden">
        {list.map(({ title }, i) => (
          <button key={title} type="button" aria-label={title} aria-pressed={i === shown} onClick={() => go(i, "smooth")} className="grid h-11 w-8 place-items-center">
            <span className={`h-2 rounded-full transition-all ${i === shown ? "w-6 bg-violet" : "w-2 bg-ink/25"}`} />
          </button>
        ))}
      </div>
    </>
  );
}
