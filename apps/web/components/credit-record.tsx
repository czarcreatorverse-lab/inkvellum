"use client";
import { explorerAddress, explorerTx, type AgentCredit } from "@vellum-ink/config";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { isAddress } from "viem";
import { day, getAgentCredit } from "@/lib/credit";
import { money } from "@/lib/site";

export function CreditRecord() {
  const linked = useSearchParams().get("agent") ?? "";
  const [input, setInput] = useState(linked);
  const [state, setState] = useState<{ loading?: boolean; error?: string; data?: AgentCredit }>({});
  const run = async (value: string) => {
    if (!isAddress(value.trim(), { strict: false })) return setState({ error: "Paste a complete Ink address." });
    setState({ loading: true });
    try { setState({ data: await getAgentCredit(value.trim()) }); } catch (e) { setState({ error: (e as Error).message }); }
  };
  useEffect(() => { if (linked) { setInput(linked); void run(linked); } }, [linked]);

  return (
    <section id="record" aria-labelledby="record-title" className="mt-20">
      <h2 id="record-title">Look up a credit record</h2>
      <p className="mt-3 max-w-[58ch] text-muted">Scores are worked out from events on Ink, so anyone can check one.</p>
      <form className="mt-6 flex max-w-2xl flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); void run(input); }}>
        <div className="min-w-0 grow basis-72"><label htmlFor="lookup" className="text-sm font-medium">Agent address</label><input id="lookup" className="field mt-2" spellCheck={false} value={input} onChange={(e) => setInput(e.target.value)} /></div>
        <button className="button" disabled={state.loading}>{state.loading ? "Looking…" : "Look up"}</button>
      </form>
      <div role="status" className="mt-6 grid gap-4">
        {!state.data && (
          <div className="frame pad">
            <ScoreBar components={PARTS} total={null} />
            <ul className="mt-5 grid gap-x-10 sm:grid-cols-2">{PARTS.map((c) => <li key={c.key} className="flex justify-between gap-4 border-t border-rule py-2.5"><span>{c.label}</span><span className="font-mono whitespace-nowrap text-muted">up to {c.max}</span></li>)}</ul>
          </div>
        )}
        {state.error && <p className="-order-1 rounded-[18px] bg-ink px-5 py-4 text-white">{state.error}</p>}
        {state.data && <Record credit={state.data} />}
      </div>
    </section>
  );
}

/** On-time repayments in a row, newest first, ignoring open loans. */
function streak(history: AgentCredit["history"]): number {
  const finished = history.filter((l) => l.status !== "open").sort((a, b) => Date.parse(b.closed_at!) - Date.parse(a.closed_at!));
  const broken = finished.findIndex((l) => !l.on_time);
  return broken === -1 ? finished.length : broken;
}

function Record({ credit }: { credit: AgentCredit }) {
  const run = streak(credit.history);
  return (
    <div className="frame pad">
      <ScoreBar components={credit.score.components} total={credit.score.total} />
      <p className="mt-2 text-sm text-muted">
        <a className="link font-mono break-all" href={explorerAddress(credit.agent)}>{credit.agent}</a>
        {run > 0 && `, ${run} on-time ${run === 1 ? "repayment" : "repayments in a row"}`}
      </p>
      <dl className="mt-6">
        {credit.score.components.map((c) => (
          <div key={c.key} className="grid grid-cols-[1fr_auto] gap-x-6 border-t border-rule py-3">
            <dt className="font-medium">{c.label}</dt><dd className="font-mono">{c.points} / {c.max}</dd>
            <dd className="col-span-2 max-w-[62ch] text-sm text-muted">{c.reason}</dd>
          </div>
        ))}
      </dl>
      <h3 className="mt-8">Loans</h3>
      {credit.history.length === 0 ? <p className="mt-2 text-muted">None yet.</p> : (
        <div className="mt-2 overflow-x-auto">
          <table className="data">
            <thead><tr><th>Drawn</th><th>Result</th><th className="num">Amount</th><th className="num max-sm:hidden">Fee</th></tr></thead>
            <tbody>
              {credit.history.map((l) => (
                <tr key={l.id}>
                  <td className="whitespace-nowrap"><a className="link" href={explorerTx(l.draw_tx)}>{day(l.borrowed_at)}</a></td>
                  <td>{l.status === "open" ? `Due ${day(l.due_at)}` : <a className="link" href={explorerTx(l.close_tx!)}>{l.status === "defaulted" ? "Defaulted" : `Repaid ${day(l.closed_at!)}${l.on_time ? "" : ", late"}${l.qualified ? ", qualified" : ""}`}</a>}</td>
                  <td className="num">{money(Number(l.principal_usd))}</td><td className="num max-sm:hidden">{money(Number(l.fee_usd), 4)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

type Part = { key: string; label: string; max: number; points: number };
/** The parts of a score and what each can add, shown before anyone is looked up. */
const PARTS: Part[] = ([
  ["capital_at_risk", "Repaid with others’ money at risk", 300], ["qualified_loans", "Loans held a week or more", 200], ["sponsor_backing", "Backed by an outside sponsor", 150],
  ["x402_usage", "x402 activity, last 30 days", 150], ["clean_streak", "Account age without a default", 100], ["vouching", "Reliability as a sponsor", 100],
] as const).map(([key, label, max]) => ({ key, label, max, points: 0 }));

/** 0 to 1,000, one segment per part, each as wide as the points it can give. */
function ScoreBar({ components, total }: { components: readonly Part[]; total: number | null }) {
  return (
    <div>
      <p className="text-sm font-semibold">Vellum Credit Score</p>
      <p className="mt-1 font-mono text-5xl tracking-tight tabular-nums">{total === null ? <span className="text-muted">0–1000</span> : <><span className="text-violet">{total}</span> <span className="text-2xl text-muted">of 1,000</span></>}</p>
      <div className="mt-5 flex gap-1" role="img" aria-label={components.map((c) => (total === null ? `${c.label}: up to ${c.max}` : `${c.label}: ${c.points} of ${c.max}`)).join(". ")}>
        {components.map((c) => (
          <div key={c.key} className="h-5 min-w-0 overflow-hidden rounded-full border border-violet bg-violet-tint" style={{ flex: `${c.max} 1 0` }}><div className="h-full bg-violet" style={{ width: `${(c.points / c.max) * 100}%` }} /></div>
        ))}
      </div>
    </div>
  );
}
