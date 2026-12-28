"use client";
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";

/** A radio group drawn as a segmented control. `inline` puts a small label beside it instead of a heading above. */
export function Pills<T extends string | number>({ legend, hideLegend, inline, ink, name, options, value, onChange }: {
  legend: string; hideLegend?: boolean; inline?: boolean; ink?: boolean; name: string; options: readonly { value: T; label: string }[]; value: T; onChange: (v: T) => void;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className={hideLegend || inline ? "sr-only" : "mb-3 text-sm font-semibold"}>{legend}</legend>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {inline && <span className="eyebrow max-sm:basis-full" aria-hidden="true">{legend}</span>}
        <div className={`segments ${ink ? "segments-ink" : ""}`}>
          {options.map((o) => (
            <label key={o.value} className="cursor-pointer">
              <input type="radio" name={name} value={o.value} className="peer sr-only" checked={value === o.value} onChange={() => onChange(o.value)} />
              <span className="segment">{o.label}</span>
            </label>
          ))}
        </div>
      </div>
    </fieldset>
  );
}

/** Arrow, Home and End keys for a tablist whose tabs have ids `${id}-${index}`. A vertical one also takes Up and Down. */
export const tabKeys = (id: string, count: number, value: number, onChange: (i: number) => void, vertical = false) => (e: KeyboardEvent) => {
  const key = vertical ? e.key.replace("Down", "Right").replace("Up", "Left") : e.key;
  const next = { ArrowRight: (value + 1) % count, ArrowLeft: (value - 1 + count) % count, Home: 0, End: count - 1 }[key];
  if (next === undefined) return;
  e.preventDefault();
  onChange(next);
  document.getElementById(`${id}-${next}`)?.focus();
};

/** Underline tabs. Pair with an element that has id `${id}-panel` and role="tabpanel". */
export function Tabs({ id, label, items, value, onChange, className = "" }: { id: string; label: string; items: readonly string[]; value: number; onChange: (i: number) => void; className?: string }) {
  const row = useRef<HTMLDivElement>(null);
  // Where the row scrolls, keep the chosen tab in sight without moving the page.
  useEffect(() => {
    const el = row.current!;
    const tab = el.children[value] as HTMLElement;
    el.scrollLeft += tab.getBoundingClientRect().left - el.getBoundingClientRect().left - (el.clientWidth - tab.offsetWidth) / 2;
  }, [value]);
  return (
    <div ref={row} role="tablist" aria-label={label} className={`tabs ${className}`} onKeyDown={tabKeys(id, items.length, value, onChange)}>
      {items.map((item, i) => (
        <button key={item} id={`${id}-${i}`} type="button" role="tab" className="tab" aria-selected={value === i} aria-controls={`${id}-panel`} tabIndex={value === i ? 0 : -1} onClick={() => onChange(i)}>{item}</button>
      ))}
    </div>
  );
}

export const Arrow = () => <span aria-hidden="true" className="ml-2 font-mono text-[0.8125rem] font-normal opacity-80">→</span>;

/** A section's heading on a hairline, with an optional note below it and actions on the right. */
export const SectionHead = ({ id, eyebrow, title, note, children }: { id: string; eyebrow: string; title: ReactNode; note?: ReactNode; children?: ReactNode }) => (
  <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-6 border-b border-rule pb-7">
    <div className="min-w-0">
      <p className="eyebrow mb-3">{eyebrow}</p>
      <h2 id={id}>{title}</h2>
      {note && <p className="mt-3 max-w-[60ch] text-muted">{note}</p>}
    </div>
    {children && <div className="flex flex-wrap gap-2.5">{children}</div>}
  </div>
);

export const Stat = ({ label, children, accent }: { label: string; children: ReactNode; accent?: boolean }) => (
  <div className={`min-w-0 rounded-[14px] p-5 ${accent ? "border border-violet bg-violet text-white" : "border border-rule bg-surface shadow-[0_1px_2px_rgb(10_9_15/0.04)]"}`}>
    <dt className={`text-sm ${accent ? "text-white" : "text-muted"}`}>{label}</dt>
    <dd className="mt-2 font-mono text-[clamp(1.6rem,3.4vw,2.25rem)] leading-none tracking-tight tabular-nums">{children}</dd>
  </div>
);
