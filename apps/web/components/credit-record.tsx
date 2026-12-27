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
      <p className="mt-3 max-w-[58ch] text-wash">Scores are worked out from events on Ink, so anyone can check one.</p>
      <form className="mt-6 flex max-w-2xl flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); void run(input); }}>
        <div className="min-w-0 grow basis-72"><label htmlFor="lookup" className="text-sm font-medium">Agent address</label><input id="lookup" className="field mt-2" spellCheck={false} value={input} onChange={(e) => setInput(e.target.value)} /></div>
        <button className="button" disabled={state.loading}>{state.loading ? "Looking…" : "Look up"}</button>
      </form>
      <div role="status" className="mt-8">
        {state.error && <p className="border-l-2 border-ink pl-4">{state.error}</p>}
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
    <div className="sheet p-6 md:p-9">
      <p className="font-display text-5xl"><span className="text-violet">{credit.score.total}</span> <span className="text-2xl text-wash">of 1,000</span></p>
      <p className="mt-2 text-sm text-wash">
        <a className="link font-mono break-all" href={explorerAddress(credit.agent)}>{credit.agent}</a>
        {run > 0 && `, ${run} on-time ${run === 1 ? "repayment" : "repayments in a row"}`}
      </p>
      <dl className="mt-6">
        {credit.score.components.map((c) => (
          <div key={c.key} className="grid grid-cols-[1fr_auto] gap-x-6 border-t border-rule py-3">
            <dt className="font-medium">{c.label}</dt><dd className="font-mono">{c.points} / {c.max}</dd>
            <dd className="col-span-2 max-w-[62ch] text-sm text-wash">{c.reason}</dd>
          </div>
        ))}
      </dl>
      <h3 className="mt-8">Loans</h3>
      {credit.history.length === 0 ? <p className="mt-2 text-wash">None yet.</p> : (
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
