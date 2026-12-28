"use client";
import type { KeyboardEvent, ReactNode } from "react";

/** A radio group drawn as pills. */
export function Pills<T extends string | number>({ legend, hideLegend, name, options, value, onChange }: {
  legend: string; hideLegend?: boolean; name: string; options: readonly { value: T; label: string }[]; value: T; onChange: (v: T) => void;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className={hideLegend ? "sr-only" : "mb-3 text-sm font-semibold"}>{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <label key={o.value} className="cursor-pointer">
            <input type="radio" name={name} value={o.value} className="peer sr-only" checked={value === o.value} onChange={() => onChange(o.value)} />
            <span className="pill">{o.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Arrow, Home and End keys for a tablist whose tabs have ids `${id}-${index}`. */
export const tabKeys = (id: string, count: number, value: number, onChange: (i: number) => void) => (e: KeyboardEvent) => {
  const next = { ArrowRight: (value + 1) % count, ArrowLeft: (value - 1 + count) % count, Home: 0, End: count - 1 }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  onChange(next);
  document.getElementById(`${id}-${next}`)?.focus();
};

/** Pill tabs. Pair with an element that has id `${id}-panel` and role="tabpanel". */
export function Tabs({ id, label, items, value, onChange }: { id: string; label: string; items: readonly string[]; value: number; onChange: (i: number) => void }) {
  return (
    <div role="tablist" aria-label={label} className="flex flex-wrap gap-2" onKeyDown={tabKeys(id, items.length, value, onChange)}>
      {items.map((item, i) => (
        <button key={item} id={`${id}-${i}`} type="button" role="tab" className="pill" aria-selected={value === i} aria-controls={`${id}-panel`} tabIndex={value === i ? 0 : -1} onClick={() => onChange(i)}>{item}</button>
      ))}
    </div>
  );
}

export const Stat = ({ label, children, accent }: { label: string; children: ReactNode; accent?: boolean }) => (
  <div className={`min-w-0 rounded-[22px] p-5 ${accent ? "bg-violet text-white" : "border border-rule bg-surface"}`}>
    <dt className={`text-sm ${accent ? "text-white" : "text-muted"}`}>{label}</dt>
    <dd className="mt-2 font-mono text-[clamp(1.6rem,3.4vw,2.25rem)] leading-none tracking-tight tabular-nums">{children}</dd>
  </div>
);
