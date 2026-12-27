"use client";
import { explorerAddress, explorerTx, verifyReceipt, type InferenceReceipt, type ReceiptCheck } from "@vellum-ink/config";
import { useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { isAddress, isHash } from "viem";
import { GATEWAY_URL, RECEIPT_SIGNER } from "@/lib/site";

async function load<T>(path: string): Promise<T> {
  let res: Response;
  try { res = await fetch(`${GATEWAY_URL}${path}`); } catch { throw new Error("The gateway cannot be reached. Try again shortly."); }
  if (res.status === 404) throw new Error("No receipt has that ID.");
  if (!res.ok) throw new Error(`The gateway returned an error (${res.status}).`);
  return (await res.json()) as T;
}

async function check(input: string): Promise<{ receipt: InferenceReceipt; result: ReceiptCheck }> {
  const text = input.trim();
  let receipt: InferenceReceipt;
  if (text.startsWith("{")) {
    let parsed: { receipt?: InferenceReceipt } & InferenceReceipt;
    try { parsed = JSON.parse(text); } catch { throw new Error("That is not complete JSON. Paste the whole receipt."); }
    receipt = parsed.receipt ?? parsed; // the receipt endpoint wraps it
  } else {
    receipt = (await load<{ receipt: InferenceReceipt }>(`/v1/receipts/${encodeURIComponent(text)}`)).receipt;
  }
  if (!receipt.tokens || !receipt.pricing || !receipt.signature) throw new Error("That JSON is not a Vellum Ink receipt.");
  const signer = RECEIPT_SIGNER ?? (await load<{ receiptSigner: string }>("/.well-known/x402.json")).receiptSigner;
  if (!isAddress(signer)) throw new Error("The gateway publishes no receipt signer.");
  return { receipt, result: await verifyReceipt(receipt, signer) };
}

export function Verifier() {
  const linked = useSearchParams().get("id") ?? "";
  const [input, setInput] = useState(linked);
  const [state, setState] = useState<{ loading?: boolean; error?: string; done?: Awaited<ReturnType<typeof check>> }>({});

  const run = async (value: string) => {
    if (!value.trim()) return setState({ error: "Paste a receipt first." });
    setState({ loading: true });
    try { setState({ done: await check(value) }); } catch (e) { setState({ error: (e as Error).message }); }
  };
  useEffect(() => { if (linked) void run(linked); }, [linked]);

  return (
    <>
      <form className="mt-10 grid justify-items-start gap-4" onSubmit={(e) => { e.preventDefault(); void run(input); }}>
        <label htmlFor="receipt" className="text-sm font-medium">Receipt ID or JSON</label>
        <textarea id="receipt" rows={5} spellCheck={false} className="field" value={input} onChange={(e) => setInput(e.target.value)} />
        <button className="button" disabled={state.loading}>{state.loading ? "Checking…" : "Verify"}</button>
      </form>
      <div role="status" className="mt-10">
        {state.error && <p className="border-l-2 border-ink pl-4">{state.error}</p>}
        {state.done && <Result {...state.done} />}
      </div>
    </>
  );
}

function Result({ receipt: r, result }: { receipt: InferenceReceipt; result: ReceiptCheck }) {
  const rows: [string, ReactNode][] = [
    ["Model", `${r.model} (${r.tier})`],
    ["Prompt tokens", r.tokens.prompt.toLocaleString("en-US")],
    ["Completion tokens", r.tokens.completion.toLocaleString("en-US")],
    ["Total tokens", `${r.tokens.total.toLocaleString("en-US")}${r.usage_source === "estimated" ? " (estimated)" : ""}`],
    ["Provider cost", `$${r.pricing.wholesale_usd}`],
    ["Cost with spread", `$${r.pricing.metered_usdc} (${r.pricing.spread_bps / 100}%)`],
    ["Charged", `$${r.pricing.charged_usdc}`],
    ["Failovers", r.failover_attempts],
    ["Time", r.timestamp_utc],
    ["Payer", isAddress(r.payer) ? <a className="link" href={explorerAddress(r.payer)}>{r.payer}</a> : "Invalid address"],
    ["Payment", r.tx_hash === null ? "Paid from prepaid balance" : isHash(r.tx_hash) ? <a className="link" href={explorerTx(r.tx_hash)}>{r.tx_hash}</a> : "Invalid transaction"],
  ];
  return (
    <section className="sheet p-6 md:p-9">
      <h2 className={result.valid ? "text-violet" : undefined}>{result.valid ? "Signature is genuine" : "Do not trust this receipt"}</h2>
      <p className="mt-2 text-wash">
        {result.valid ? "Vellum Ink signed exactly these values. Open the payment to see the transfer on Ink." : `${result.reason}.`}
      </p>
      <dl className="mt-6">
        {rows.map(([k, v]) => (
          <div key={k} className="grid gap-x-6 border-t border-rule py-2.5 sm:grid-cols-[11rem_1fr]">
            <dt className="text-sm text-wash">{k}</dt><dd className="font-mono text-sm break-all">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
