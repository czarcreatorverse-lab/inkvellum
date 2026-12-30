"use client";
import { explorerAddress, explorerTx, type AgentCreditReply, type CreditLoan } from "@inkvellum/config";
import { useState } from "react";
import { isAddress } from "viem";
import { day, getAgentCredit } from "@/lib/credit";
import { money } from "@/lib/site";
import { Params } from "./params";

export function CreditRecord() {
  const [input, setInput] = useState("");
  const [state, setState] = useState<{ loading?: boolean; error?: string; data?: AgentCreditReply }>({});
  const run = async (value: string) => {
    if (!isAddress(value.trim(), { strict: false })) return setState({ error: "Paste a complete Ink address." });
    setState({ loading: true });
    try { setState({ data: await getAgentCredit(value.trim()) }); } catch (e) { setState({ error: (e as Error).message }); }
  };

  return (
    <section id="record" aria-labelledby="record-title" className="mt-20">
      <Params onRead={(params) => { const agent = params.get("agent"); if (agent) { setInput(agent); void run(agent); } }} />
      <h2 id="record-title">Public credit score</h2>
      <p className="mt-3 max-w-[58ch] text-muted">Scores are worked out from events on Ink, so anyone can check one. Loans on Tydro and on the inkVellum pool both count.</p>
      <form className="mt-6 flex max-w-2xl flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); void run(input); }}>
        <div className="min-w-0 grow basis-72"><label htmlFor="lookup" className="text-sm font-medium">Agent address</label><input id="lookup" className="field mt-2" spellCheck={false} value={input} onChange={(e) => setInput(e.target.value)} /></div>
        <button className="button" disabled={state.loading}>{state.loading ? "Looking…" : "Look up"}</button>
      </form>
      <div role="status" className="mt-6 grid gap-4">
        {!state.data && <Preview />}
        {state.error && <p className="-order-1 rounded-[18px] bg-ink px-5 py-4 text-white">{state.error}</p>}
        {state.data && <Record credit={state.data} />}
      </div>
    </section>
  );
}

/** On-time repayments in a row, newest first, ignoring open loans. */
function streak(history: CreditLoan[]): number {
  const finished = history.filter((l) => l.status !== "open").sort((a, b) => Date.parse(b.closed_at!) - Date.parse(a.closed_at!));
  const broken = finished.findIndex((l) => !l.on_time);
  return broken === -1 ? finished.length : broken;
}

function Record({ credit }: { credit: AgentCreditReply }) {
  const history = credit.mode === "inkvellum-pool" ? credit.history : [];
  const run = streak(history);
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
      {credit.tydro_loans.length > 0 && (
        <div className="mt-2 overflow-x-auto">
          <table className="data">
            <thead><tr><th>Borrowed on Tydro</th><th>Result</th><th className="num">Amount</th></tr></thead>
            <tbody>
              {credit.tydro_loans.map((l) => (
                <tr key={l.borrow_tx}>
                  <td className="whitespace-nowrap"><a className="link" href={explorerTx(l.borrow_tx)}>{day(l.borrowed_at)}</a></td>
                  <td>{l.repay_tx ? <a className="link" href={explorerTx(l.repay_tx)}>Repaid {day(l.repaid_at!)}{l.qualified && ", held 7+ days"}</a> : "Not repaid by the agent"}</td>
                  <td className="num">{money(Number(l.principal_usd))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {history.length === 0 ? credit.tydro_loans.length === 0 && <p className="mt-2 text-muted">None yet.</p> : (
        <div className="mt-2 overflow-x-auto">
          <table className="data">
            <thead><tr><th>Drawn</th><th>Result</th><th className="num">Amount</th><th className="num max-sm:hidden">Fee</th></tr></thead>
            <tbody>
              {history.map((l) => (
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
/** The parts of a score, what each can add, and made-up points for the preview. */
const PARTS = ([
  ["capital_at_risk", "Capital at Risk", 300, 180, "Repaid loans that others stood to lose"], ["qualified_loans", "7-Day Loans", 200, 120, "Loans held a week or more"],
  ["sponsor_backing", "Sponsor Backing", 150, 75, "An outside sponsor’s current backing"], ["x402_usage", "x402 Activity", 150, 64, "Paid calls in the last 30 days"],
  ["clean_streak", "Account Age", 100, 40, "Days without a default"], ["vouching", "Vouching", 100, 20, "Reliability as a sponsor"],
] as const).map(([key, label, max, sample, about]) => ({ key, label, max, sample, about }));

/** How a score is built, before anyone is looked up. The sample shows a filled-in one. */
function Preview() {
  const [sample, setSample] = useState(false);
  const parts = PARTS.map((p) => ({ ...p, points: sample ? p.sample : 0 }));
  return (
    <div className="frame pad">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <p className="tag">Preview</p>
        <button type="button" className="button-ghost" onClick={() => setSample(!sample)}>{sample ? "Clear sample" : "Load sample agent"}</button>
      </div>
      <ScoreBar components={parts} total={sample ? parts.reduce((t, p) => t + p.points, 0) : null} />
      {sample && <p className="mt-4 text-sm">These points are made up to show how a score looks. They do not belong to a real agent.</p>}
      <dl className="mt-5 grid gap-x-10 sm:grid-cols-2">
        {parts.map((p) => (
          <div key={p.key} className="grid grid-cols-[1fr_auto] gap-x-4 border-t border-rule py-3">
            <dt className="font-semibold">{p.label}</dt><dd className="font-mono whitespace-nowrap">{sample ? `${p.points} / ${p.max}` : `up to ${p.max}`}</dd>
            <dd className="col-span-2 text-sm text-muted">{p.about}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** 0 to 1,000, one segment per part, each as wide as the points it can give. */
function ScoreBar({ components, total }: { components: readonly Part[]; total: number | null }) {
  return (
    <div>
      <p className="text-sm font-semibold">inkVellum Credit Score</p>
      <p className="mt-1 font-mono text-5xl tracking-tight tabular-nums">{total === null ? <span className="text-muted">0–1000</span> : <><span className="text-violet">{total}</span> <span className="text-2xl text-muted">of 1,000</span></>}</p>
      <div className="mt-5 flex gap-1" role="img" aria-label={components.map((c) => (total === null ? `${c.label}: up to ${c.max}` : `${c.label}: ${c.points} of ${c.max}`)).join(". ")}>
        {components.map((c) => (
          <div key={c.key} className="h-5 min-w-0 overflow-hidden rounded-full border border-violet bg-violet-tint" style={{ flex: `${c.max} 1 0` }}><div className="h-full bg-violet" style={{ width: `${(c.points / c.max) * 100}%` }} /></div>
        ))}
      </div>
    </div>
  );
}
