"use client";
import { explorerAddress, explorerTx, ink, verifyReceipt, type InferenceReceipt, type ReceiptCheck } from "@inkvellum/config";
import { useRef, useState, type ReactNode } from "react";
import { createPublicClient, fallback, http, isAddress, isAddressEqual, isHash, parseAbi, parseEventLogs, parseUnits, TransactionReceiptNotFoundError, type Address } from "viem";
import { SAMPLE_RECEIPT } from "@/lib/sample";
import { askGateway, RECEIPT_SIGNER } from "@/lib/site";
import { Params } from "./params";
import { InkVellumMark } from "./InkVellumMark";

async function load<T>(path: string): Promise<T> {
  const res = await askGateway(path);
  if (res.status === 404) throw new Error("No receipt has that ID.");
  if (!res.ok) throw new Error(`The gateway returned an error (${res.status}).`);
  return (await res.json()) as T;
}

async function check(input: string, trusted?: Address): Promise<{ receipt: InferenceReceipt; result: ReceiptCheck }> {
  const text = input.trim();
  let receipt: InferenceReceipt;
  if (text.startsWith("{")) {
    let parsed: { receipt?: InferenceReceipt } & InferenceReceipt;
    try { parsed = JSON.parse(text); } catch { throw new Error("That is not complete JSON. Paste the whole receipt."); }
    receipt = parsed.receipt ?? parsed; // the receipt endpoint wraps it
  } else {
    receipt = (await load<{ receipt: InferenceReceipt }>(`/v1/receipts/${encodeURIComponent(text)}`)).receipt;
  }
  if (!receipt.tokens || !receipt.pricing || !receipt.signature) throw new Error("That JSON is not an inkVellum receipt.");
  const signer = trusted ?? RECEIPT_SIGNER ?? (await load<{ receiptSigner: string }>("/.well-known/x402.json")).receiptSigner;
  if (!isAddress(signer)) throw new Error("The gateway publishes no receipt signer.");
  const result = await verifyReceipt(receipt, signer);
  const { prompt, completion, total } = receipt.tokens;
  const adds = [prompt, completion, total].every((n) => Number.isSafeInteger(n) && n >= 0) && prompt + completion === total;
  return { receipt, result: result.valid && !adds ? { valid: false, reason: "The token counts do not add up" } : result };
}

type Payment = "confirmed" | "missing" | "prepaid" | "unreachable";
const transfer = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);

/** Whether the transaction a receipt names really moved that amount from its payer. */
async function checkPayment(r: InferenceReceipt): Promise<Payment> {
  if (r.tx_hash === null) return "prepaid";
  const client = createPublicClient({ chain: ink, transport: fallback(ink.rpcUrls.default.http.map((u) => http(u, { timeout: 8_000 }))) });
  try {
    const tx = await client.getTransactionReceipt({ hash: r.tx_hash });
    const amount = parseUnits(r.pricing.charged_usdc, 6);
    const moved = parseEventLogs({ abi: transfer, logs: tx.logs }).some((l) => isAddressEqual(l.address, r.asset) && isAddressEqual(l.args.from, r.payer) && l.args.value === amount);
    return tx.status === "success" && moved ? "confirmed" : "missing";
  } catch (e) {
    return e instanceof TransactionReceiptNotFoundError ? "missing" : "unreachable";
  }
}

type Done = { receipt: InferenceReceipt; result: ReceiptCheck; payment?: Payment };

export function Verifier() {
  const [input, setInput] = useState("");
  const [state, setState] = useState<{ loading?: boolean; error?: string; done?: Done }>({});
  const latest = useRef(0);

  const run = async (value: string, signer?: Address) => {
    if (!value.trim()) return setState({ error: "Paste a receipt first." });
    const id = ++latest.current; // a slower, older check must not replace a newer one
    const show = (next: typeof state) => { if (id === latest.current) setState(next); };
    show({ loading: true });
    try {
      const { receipt, result } = await check(value, signer);
      if (!result.valid) return show({ done: { receipt, result } });
      show({ loading: true, done: { receipt, result } });
      show({ done: { receipt, result, payment: await checkPayment(receipt) } });
    } catch (e) { show({ error: (e as Error).message }); }
  };
  const loadSample = () => {
    const json = JSON.stringify(SAMPLE_RECEIPT, null, 2);
    setInput(json);
    void run(json, SAMPLE_RECEIPT.signer); // its signer ships with the site, so this works with no gateway
  };
  const open = (params: URLSearchParams) => {
    const id = params.get("id");
    if (id) { setInput(id); void run(id); } else if (params.has("sample")) loadSample();
  };

  return (
    <div className={`mt-3 grid gap-3 lg:grid-cols-2 ${state.done ? "items-start" : ""}`}>
      <Params onRead={open} />
      <form className="frame pad" onSubmit={(e) => { e.preventDefault(); void run(input); }}>
        <label htmlFor="receipt" className="text-sm font-semibold">Receipt ID or JSON</label>
        <textarea id="receipt" rows={12} spellCheck={false} className="field mt-3 text-sm!" value={input} onChange={(e) => setInput(e.target.value)} />
        <div className="mt-4 flex flex-wrap gap-2">
          <button className="button" disabled={state.loading}>{state.loading ? "Checking…" : "Verify"}</button>
          <button type="button" className="button-ghost" onClick={loadSample}>Load sample receipt</button>
        </div>
      </form>
      <div role="status" className="flex min-w-0 flex-col gap-3">
        {state.error && <p className="rounded-[28px] bg-ink px-6 py-5 text-white">{state.error}</p>}
        {state.done && <Result {...state.done} />}
        {!state.done && <Blueprint />}
      </div>
    </div>
  );
}

const CHECKS = [
  ["Signer Pinning", "The signature must come from inkVellum’s published key, not just any key."],
  ["Canonical Signature", "The receipt is rebuilt byte for byte, so one changed digit breaks it."],
  ["Exact Token Accounting", "Prompt and completion tokens must add up to the signed total."],
  ["Ink #57073 Settlement Tx", "The transaction must exist on Ink and move the exact amount from the payer."],
] as const;

function Blueprint() {
  return (
    <section className="frame pad flex grow flex-col" aria-labelledby="checks">
      <h2 id="checks" className="text-2xl">Four checks, in your browser</h2>
      <ol className="mt-4 flex grow flex-col">
        {CHECKS.map(([name, text], i) => (
          <li key={name} className="flex grow items-center gap-4 border-t border-rule py-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-full border border-violet font-mono text-violet" aria-hidden="true">{i + 1}</span>
            <div><h3 className="text-base">{name}</h3><p className="text-sm text-muted">{text}</p></div>
          </li>
        ))}
      </ol>
    </section>
  );
}

const PAYMENT_NOTE: Record<Payment, string> = {
  confirmed: "inkVellum signed exactly these values, and the payment is on Ink.",
  missing: "inkVellum signed these values, but the payment it names was not found on Ink.",
  prepaid: "inkVellum signed exactly these values. The call was paid from a prepaid balance, so it has no transaction of its own.",
  unreachable: "inkVellum signed exactly these values. Ink could not be reached to look up the payment.",
};

function Result({ receipt: r, result, payment }: Done) {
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
    <section className="frame pad" aria-label="Result">
      {/* Only a genuine signature earns the logo. */}
      {result.valid && <p className="mb-4 flex items-center gap-2 text-sm font-semibold"><InkVellumMark size={18} />Issued by inkVellum</p>}
      {payment === "confirmed" && <p className="inline-flex items-center gap-2 rounded-full bg-violet px-5 py-2.5 font-bold text-white"><span aria-hidden="true">✓</span>VERIFIED ON INK</p>}
      <h2 className={payment === "confirmed" ? "mt-4" : ""}>{result.valid ? "Signature is genuine" : "Do not trust this receipt"}</h2>
      <p className="mt-2 text-muted">{!result.valid ? `${result.reason}.` : payment ? PAYMENT_NOTE[payment] : "Looking up the payment on Ink…"}</p>
      <dl className="mt-6">
        {rows.map(([k, v]) => (
          <div key={k} className="grid gap-x-6 border-t border-rule py-2.5 sm:grid-cols-[11rem_1fr]">
            <dt className="text-sm text-muted">{k}</dt><dd className="font-mono text-sm break-all">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
