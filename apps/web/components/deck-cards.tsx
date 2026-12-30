"use client";
import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { SAMPLE_RECEIPT } from "@/lib/sample";
import { money, VLM_TOKEN } from "@/lib/site";
import { InkVellumMark } from "./InkVellumMark";

export interface DeckFigures { spreadBps: number; minCharge: number; /** Null when Ink cannot be read. */ supplyApr: number | null; borrowApr: number | null }
/** Shown, and marked as an example, when Tydro's live rate is unavailable. */
export const EXAMPLE_APR = 0.0341;
const percent = (n: number) => `${(n * 100).toFixed(2)}%`;
const CENTER = 2;

const Tag = ({ children, className = "" }: { children: ReactNode; className?: string }) => <span className={`font-mono text-[0.6875rem] font-medium tracking-wide uppercase ${className}`}>{children}</span>;
const Metric = ({ children, label }: { children: ReactNode; label: string }) => (
  <div><p className="text-4xl leading-none font-semibold tracking-tight whitespace-nowrap tabular-nums">{children}</p><p className="mt-2 font-mono text-xs opacity-80">{label}</p></div>
);
const Icon = ({ children, className = "" }: { children: ReactNode; className?: string }) => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 ${className}`} aria-hidden="true">{children}</svg>
);

interface Card { title: string; line: string; href: string; skin: string; top: ReactNode; middle: ReactNode }

const cards = ({ spreadBps, minCharge, supplyApr, borrowApr }: DeckFigures): Card[] => [
  {
    title: "$VLM 0% Spread", line: VLM_TOKEN ? "At-cost frontier models" : "At cost, once $VLM is live", href: "/#pricing", skin: "border-black/10 bg-[#EFEAFF] text-ink",
    top: <><Tag>01 · Seat</Tag><InkVellumMark size={20} variant="light-bg" /></>,
    middle: <><Metric label="router markup">0.00%</Metric><p className="mt-4 inline-block rounded-full border border-black/15 bg-white/60 px-2.5 py-1 font-mono text-[0.6875rem] whitespace-nowrap">{spreadBps / 100}% std → 0% $VLM</p></>,
  },
  {
    title: "Signed Receipts", line: "Every call provable onchain", href: "/verify", skin: "border-black/10 bg-white text-ink",
    top: <><Tag>02 · EIP-191</Tag><Icon className="text-violet"><path d="M12 3l2.4 1.8 3-.1.8 2.9 2.5 1.7-1 2.7 1 2.7-2.5 1.7-.8 2.9-3-.1L12 21l-2.4-1.8-3 .1-.8-2.9-2.5-1.7 1-2.7-1-2.7 2.5-1.7.8-2.9 3 .1z" /><path d="M8.8 12.2l2.2 2.2 4.2-4.4" /></Icon></>,
    middle: (
      <div className="rounded-xl border border-black/8 bg-bg p-3 font-mono text-[0.6875rem] leading-5 whitespace-nowrap">
        <p>tx: {SAMPLE_RECEIPT.tx_hash!.slice(0, 6)}…{SAMPLE_RECEIPT.tx_hash!.slice(-4)}</p>
        <p>ink #57073 · {money(Number(SAMPLE_RECEIPT.pricing.charged_usdc), 3)}</p>
        <p className="mt-2 border-t border-dashed border-black/15 pt-2 font-medium text-violet">VERIFIED ✓</p>
      </div>
    ),
  },
  {
    title: "x402 Per-Call", line: "No keys, no prepaid balance", href: "/integrations", skin: "border-white/12 bg-ink bg-[radial-gradient(circle_at_100%_0%,rgb(113_50_245/0.45),transparent_60%)] text-white",
    top: (
      <>
        <span className="flex items-center gap-2"><span className="relative flex size-2" aria-hidden="true"><span className="absolute inset-0 rounded-full bg-violet motion-safe:animate-pulse-node" /><span className="relative size-2 rounded-full bg-violet" /></span><Tag>03 · Live</Tag></span>
        <Tag className="rounded-full border border-white/25 px-2 py-0.5">HTTP 402</Tag>
      </>
    ),
    middle: <><Metric label="smallest charge">{money(minCharge, 3)}<span className="text-xl text-violet-soft"> / call</span></Metric><p className="mt-4 inline-block rounded-lg border border-white/10 bg-white/6 px-2.5 py-1.5 font-mono text-[0.6875rem] whitespace-nowrap text-white/80">POST /v1/chat → USDC</p></>,
  },
  {
    title: "Tydro Yield", line: "Principal stays in Tydro", href: "/yield", skin: "border-white/12 bg-violet bg-[linear-gradient(to_bottom,rgb(255_255_255/0.14),transparent_35%)] text-white",
    top: <><Tag className="-ml-1 rounded-full bg-white/15 px-2 py-0.5">04 · Aave v3</Tag><Icon><path d="M3 17l6-6 4 4 8-8" /><path d="M15 7h6v6" /></Icon></>,
    middle: (
      <>
        <Metric label={supplyApr === null ? "USDC APR, example" : "USDC APR"}>{percent(supplyApr ?? EXAMPLE_APR)}</Metric>
        <svg viewBox="0 0 180 48" className="mt-4 w-full" fill="none" aria-hidden="true">
          <path d="M2 44C22 43 30 36 48 37s26-9 44-10 24 1 40-8 26-8 42-13" stroke="#fff" strokeWidth="2.25" strokeLinecap="round" /><circle cx="174" cy="6" r="4" fill="#fff" />
        </svg>
      </>
    ),
  },
  {
    title: "Credit Lines", line: "Auto-borrow on HTTP 402", href: "/credit", skin: "border-violet/30 bg-[#171522] text-white",
    top: <><Tag className="-ml-1 rounded-full bg-violet/20 px-2 py-0.5 text-[#C4B5FD]">05 · On Tydro</Tag><Icon className="text-[#C4B5FD]"><path d="M12 3l7.5 3v5.5c0 4.4-3 7.8-7.5 9.5-4.5-1.7-7.5-5.1-7.5-9.5V6z" /><path d="M9 12l2.2 2.2 4-4.2" /></Icon></>,
    middle: (
      <>
        <Metric label="example limit">$500</Metric>
        <div className="mt-4 h-1.5 rounded-full bg-white/12" aria-hidden="true"><div className="h-full w-[72%] rounded-full bg-linear-to-r from-violet to-white" /></div>
        <p className="mt-2.5 font-mono text-[0.625rem] whitespace-nowrap text-white/75">Tydro Aave v3 · {borrowApr === null ? "variable" : `${percent(borrowApr)} APR`}</p>
      </>
    ),
  },
];

/** Five linked cards: a fan on wide screens, a swipeable rail with dots below that. */
export function DeckCards(figures: DeckFigures) {
  const rail = useRef<HTMLUListElement>(null);
  const [shown, setShown] = useState(CENTER);
  const list = cards(figures);
  const rest = (el: HTMLElement, i: number) => {
    const card = el.children[i] as HTMLElement;
    return Math.min(el.scrollWidth - el.clientWidth, Math.max(0, card.offsetLeft - (el.clientWidth - card.offsetWidth) / 2));
  };
  const go = (i: number, behavior: ScrollBehavior) => { rail.current?.scrollTo({ left: rest(rail.current, i), behavior }); };
  useEffect(() => { go(CENTER, "instant"); }, []); // the rail opens on the live card, as the fan does
  const scrolled = () => {
    const el = rail.current!;
    const off = list.map((_, i) => Math.abs(rest(el, i) - el.scrollLeft));
    setShown(off.indexOf(Math.min(...off)));
  };
  return (
    <>
      <ul ref={rail} className="deck" aria-label="What inkVellum offers" onScroll={scrolled}>
        {list.map(({ title, line, href, skin, top, middle }, i) => (
          <li key={title} className="deck-slot" style={{ "--slot": i - CENTER, "--away": Math.abs(i - CENTER) } as CSSProperties}>
            <Link href={href} className={`deck-card ${skin}`}>
              <div className="flex min-h-6 items-center justify-between gap-2">{top}</div>
              <div>{middle}</div>
              <div><h3>{title}</h3><p className="mt-1 text-[0.8125rem] leading-snug opacity-80">{line}</p></div>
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
