"use client";
import { useState } from "react";
import { Tabs } from "./ui";

export function useCopy() {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setState("copied"); } catch { setState("failed"); }
    setTimeout(() => setState("idle"), 1_800);
  };
  return { copy, label: { idle: "Copy", copied: "Copied", failed: "Select to copy" }[state] };
}

export function CopyButton({ text, name }: { text: string; name: string }) {
  const { copy, label } = useCopy();
  return <button type="button" onClick={() => copy(text)} aria-label={`${label} ${name}`} className="min-h-9 shrink-0 rounded-full border border-rule px-3 font-sans text-[0.8125rem] font-semibold hover:border-ink"><span aria-live="polite">{label === "Select to copy" ? "Failed" : label}</span></button>;
}

const Pre = ({ children }: { children: string }) => (
  <pre tabIndex={0} className="overflow-x-auto p-5 font-mono text-[0.8125rem] leading-6"><code>{children}</code></pre>
);

export function Code({ children, label }: { children: string; label: string }) {
  const { copy, label: action } = useCopy();
  return (
    <figure className="min-w-0 overflow-hidden rounded-[22px] bg-ink text-white">
      <figcaption className="flex items-center justify-between gap-4 border-b border-white/15 pl-5 text-sm text-white/75">
        {label}
        <button type="button" onClick={() => copy(children)} className="min-h-11 px-5 font-semibold text-white hover:text-violet-soft" aria-live="polite">{action}</button>
      </figcaption>
      <Pre>{children}</Pre>
    </figure>
  );
}

export function CodeTabs({ id, label, tabs }: { id: string; label: string; tabs: readonly { name: string; code: string }[] }) {
  const [index, setIndex] = useState(0);
  const { copy, label: action } = useCopy();
  const { code } = tabs[index]!;
  return (
    <div className="on-dark min-w-0 overflow-hidden rounded-[28px] bg-ink text-white">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/15 p-4">
        <Tabs id={id} label={label} items={tabs.map((t) => t.name)} value={index} onChange={setIndex} />
        <button type="button" onClick={() => copy(code)} className="pill" aria-live="polite">{action}</button>
      </div>
      <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${index}`}><Pre>{code}</Pre></div>
    </div>
  );
}
