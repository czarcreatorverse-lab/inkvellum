"use client";
import { useState } from "react";

export function Code({ children, label }: { children: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const copy = async () => {
    try { await navigator.clipboard.writeText(children); setState("copied"); } catch { setState("failed"); }
    setTimeout(() => setState("idle"), 1_800);
  };
  return (
    <figure className="sheet min-w-0">
      <figcaption className="flex items-center justify-between border-b border-rule pl-4 text-sm text-wash">
        {label}
        <button type="button" onClick={copy} className="min-h-11 px-4 text-ink hover:text-violet" aria-live="polite">
          {state === "idle" ? "Copy" : state === "copied" ? "Copied" : "Select to copy"}
        </button>
      </figcaption>
      <pre tabIndex={0} className="overflow-x-auto p-4 font-mono text-[0.8125rem] leading-6"><code>{children}</code></pre>
    </figure>
  );
}
