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
  return <button type="button" onClick={() => copy(text)} aria-label={`${label} ${name}`} className="min-h-9 shrink-0 rounded-md border border-rule-strong px-3 font-sans text-[0.8125rem] font-semibold hover:border-ink"><span aria-live="polite">{label === "Select to copy" ? "Failed" : label}</span></button>;
}

/** Code as text, with the keys picked out when it is JSON. */
export const CodeText = ({ children }: { children: string }) => (
  <code>{children.startsWith("{") ? children.split(/("[^"\n]+")(?=:)/).map((part, i) => (i % 2 ? <span key={i} className="text-violet-soft">{part}</span> : part)) : children}</code>
);

const Pre = ({ children, className = "p-5" }: { children: string; className?: string }) => (
  <pre tabIndex={0} className={`overflow-x-auto font-mono text-[0.8125rem] leading-6 focus-visible:-outline-offset-4 ${className}`}><CodeText>{children}</CodeText></pre>
);

export function Code({ children, label }: { children: string; label: string }) {
  const { copy, label: action } = useCopy();
  return (
    <figure className="on-dark min-w-0 overflow-hidden rounded-[10px] bg-ink text-white">
      <figcaption className="flex items-center justify-between gap-4 border-b border-rule-dark py-1.5 pr-2 pl-5 font-mono text-[0.8125rem] text-white/72">
        {label}
        <CopyAction onClick={() => copy(children)}>{action}</CopyAction>
      </figcaption>
      <Pre>{children}</Pre>
    </figure>
  );
}

const CopyAction = ({ onClick, children }: { onClick: () => void; children: string }) => (
  <button type="button" onClick={onClick} className="min-h-9 shrink-0 rounded-md border border-white/20 px-3 font-sans text-[0.8125rem] font-semibold text-white hover:border-white/60" aria-live="polite">{children}</button>
);

export function CodeTabs({ id, label, tabs }: { id: string; label: string; tabs: readonly { name: string; code: string }[] }) {
  const [index, setIndex] = useState(0);
  const { copy, label: action } = useCopy();
  const { code } = tabs[index]!;
  return (
    <div className="on-dark mt-8 min-w-0 overflow-hidden rounded-[14px] bg-ink text-white">
      <div className="flex min-h-13 items-center justify-between gap-4 border-b border-rule-dark pr-2.5 pl-6">
        <Tabs id={id} label={label} items={tabs.map((t) => t.name)} value={index} onChange={setIndex} className="tabs-code min-w-0" />
        <CopyAction onClick={() => copy(code)}>{action}</CopyAction>
      </div>
      <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${index}`}><Pre className="p-6">{code}</Pre></div>
    </div>
  );
}
