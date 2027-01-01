import { randomUUID } from "node:crypto";
import {
  BRAND, chargeAtomic, estimateTokens, formatAtomic, formatPicoUsd, HOLDER_SPREAD_BPS, INK_CHAIN_ID, INK_NETWORK, PAYMENT_ASSETS, ratesFor, receiptMessage, USDC,
  verifyReceipt, wholesalePico, type InferenceReceipt, type ModelPricing, type ModelSpec, type ReceiptBody,
} from "@inkvellum/config";
import { encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { getAddress, isAddress, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import { QUOTE_TTL_MS, type Catalog } from "./catalog";
import { createHolderCheck, type InkClient } from "./chain";
import { parseCreditAuth } from "./credits";
import { CreditLines } from "./credit-line";
import type { Env } from "./env";
import { Indexer } from "./indexer";
import { buildPaymentRequired, FacilitatorsDown, parsePayment, PaymentError, PaymentProcessor, type Facilitator, type Payment } from "./payments";
import { boundUsage, chatRequest, type ChatRequest } from "./request";
import type { Store } from "./store";
import { mountTopUps } from "./topup";
import { callUpstream, maxPrice, readUsage, routesFor, UpstreamError, type Chunk, type Usage } from "./upstream";

/** Quoted when PAY_TO_ADDRESS is unset in development. Paid calls are refused in that state. */
const UNCONFIGURED_PAY_TO: Address = "0x000000000000000000000000000000000000dEaD";

export interface Deps { env: Env; store: Store; catalog: Catalog; client: InkClient; facilitators: Facilitator[]; indexer?: Indexer; fetcher?: typeof fetch }

/** A wallet that took its money away this often in a day must wait before its next call. */
const MAX_UNPAID = 3;

/** How a running call will be paid for. `landed` is set once the payment is on Ink. */
type Funding = { kind: "x402"; payment: Payment; landed: Hex | null } | { kind: "credit"; id: string; payer: Address; held: bigint };

interface Call { req: ChatRequest; model: ModelSpec; pricing: ModelPricing; spreadBps: number; funding: Funding; promptEstimate: number }

const errorBody = (message: string, type: string) => ({ error: { message, type } });

export function createApp({ env, store, catalog, client, facilitators, indexer = new Indexer(env, client, store), fetcher = fetch }: Deps) {
  const signer = privateKeyToAccount(env.ROUTER_SIGNING_KEY);
  const isHolder = createHolderCheck(env, client);
  const processor = new PaymentProcessor(facilitators, client);
  const payTo = env.PAY_TO_ADDRESS ?? UNCONFIGURED_PAY_TO;
  const canCharge = Boolean(env.PAY_TO_ADDRESS) && facilitators.length > 0;
  const lines = new CreditLines(env, client, store, indexer);
  const app = new Hono();

  app.use(cors({
    origin: "*",
    allowHeaders: ["content-type", "authorization", "payment-signature", "x-payment", "x-payer-address", "x-credit-authorization"],
    exposeHeaders: ["payment-required", "payment-response", "x-inference-receipt", "x-receipt-id"],
  }));
  app.onError((e, c) => {
    console.error("[gateway]", e);
    return c.json(errorBody("Internal error. Check your wallet before you pay again, because a payment may have gone through.", "server_error"), 500);
  });
  app.notFound((c) => c.json(errorBody("Not found", "invalid_request_error"), 404));

  app.get("/health", (c) => c.json({ status: "ok", network: INK_NETWORK, payments: canCharge ? "enabled" : "unconfigured", models: catalog.models.filter((m) => catalog.available(m)).length }));
  app.get("/v1/models", (c) => c.json(catalog.toResponse()));
  app.get("/v1/stats", async (c) => c.json(await store.stats()));
  app.get("/.well-known/x402.json", (c) => c.json({
    x402Version: 2,
    name: BRAND.name,
    description: "Pay-per-call AI inference on Ink. OpenAI-compatible, no signup.",
    website: env.NEXT_PUBLIC_SITE_URL,
    documentation: `${env.NEXT_PUBLIC_SITE_URL}/docs`,
    network: INK_NETWORK,
    chainId: INK_CHAIN_ID,
    payTo: env.PAY_TO_ADDRESS ?? null,
    receiptSigner: signer.address,
    facilitators: env.INK_FACILITATOR_URL ?? [],
    assets: PAYMENT_ASSETS.map((a) => ({ symbol: a.symbol, address: a.address, decimals: a.decimals, ...a.eip712 })),
    resources: [{
      url: `${env.GATEWAY_PUBLIC_URL}/v1/chat/completions`, method: "POST", scheme: "exact", pricing: "per-call quote, see /v1/models",
      models: catalog.models.filter((m) => catalog.available(m)).map((m) => m.id),
    }],
  }));

  app.get("/v1/receipts/:receiptId", async (c) => {
    const receipt = await store.getReceipt(c.req.param("receiptId"));
    if (!receipt) return c.json(errorBody("No such receipt", "invalid_request_error"), 404);
    const check = await verifyReceipt(receipt, signer.address);
    return c.json({ receipt, verification: { signature_valid: check.valid, signer: signer.address, settlement: await settlementStatus(receipt) } });
  });

  async function settlementStatus(receipt: InferenceReceipt) {
    if (!receipt.tx_hash) return "credit";
    try {
      return (await client.getTransactionReceipt({ hash: receipt.tx_hash })).status === "success" ? "confirmed" : "reverted";
    } catch (e) {
      return (e as Error).name === "TransactionReceiptNotFoundError" ? "not_found" : "unknown";
    }
  }

  lines.mount(app);
  mountTopUps(app, { env, store, processor, payTo, canCharge });

  app.post("/v1/chat/completions", bodyLimit({ maxSize: 4 * 1024 * 1024, onError: (c) => c.json(errorBody("Request is over 4 MB", "invalid_request_error"), 413) }), async (c) => {
    const raw = await c.req.text();
    let json: unknown;
    try { json = JSON.parse(raw); } catch { return c.json(errorBody("Body is not valid JSON", "invalid_request_error"), 400); }
    const parsed = chatRequest.safeParse(json);
    if (!parsed.success) return c.json(errorBody(z.prettifyError(parsed.error), "invalid_request_error"), 400);
    const req = parsed.data;

    const model = catalog.find(req.model);
    if (!model) return c.json(errorBody(`Unknown model "${req.model}". See /v1/models`, "invalid_request_error"), 404);
    const bound = boundUsage(req, model);
    if (bound.prompt + bound.completion > model.contextLength) return c.json(errorBody("Prompt plus max_tokens exceeds this model's context", "invalid_request_error"), 400);
    const priceFor = (pricing: ModelPricing, spreadBps: number) => chargeAtomic(wholesalePico(pricing, bound.prompt, bound.completion), spreadBps);
    // A wallet payment costs the gateway a transaction, so tiny calls have a floor. Prepaid calls do not.
    const walletPriceFor = (pricing: ModelPricing, spreadBps: number) => {
      const price = priceFor(pricing, spreadBps);
      return price > env.MIN_CHARGE_USD ? price : env.MIN_CHARGE_USD;
    };
    const spreadFor = async (wallet?: Address) => ((await isHolder(wallet)) ? HOLDER_SPREAD_BPS : env.SPREAD_BPS);

    const quote = async (error: string, wallet?: Address, extra: Record<string, unknown> = {}) => {
      const [spreadBps, credit, prepaid] = await Promise.all([spreadFor(wallet), lines.hint(wallet), wallet ? store.creditBalance(wallet) : 0n]);
      const amount = walletPriceFor(model.pricing, spreadBps);
      const body = buildPaymentRequired({
        url: `${env.GATEWAY_PUBLIC_URL}/v1/chat/completions`, amount, payTo, error,
        extensions: {
          inkvellum: {
            model: model.id, maxAmountUsd: formatAtomic(amount), maxFromBalanceUsd: formatAtomic(priceFor(model.pricing, spreadBps)), spreadBps, boundTokens: bound,
            ...(prepaid > 0n ? { prepaidBalanceUsd: formatAtomic(prepaid) } : {}),
            quoteExpiresAt: new Date(Date.now() + QUOTE_TTL_MS).toISOString(), facilitators: env.INK_FACILITATOR_URL ?? [], receiptSigner: signer.address, ...extra,
          },
          ...(credit ? { inkvellum_credit: credit } : {}),
        },
      });
      return c.json(body, 402, { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(body), "Cache-Control": "no-store" });
    };

    const claimed = c.req.header("x-payer-address");
    const claimedPayer = claimed && isAddress(claimed) ? getAddress(claimed) : undefined;
    const paymentHeader = c.req.header("payment-signature") ?? c.req.header("x-payment");
    const creditHeader = c.req.header("x-credit-authorization");

    const routes = routesFor(env, model); // checked before quoting, so nobody signs for a model that cannot answer
    if (routes.length === 0) return c.json(errorBody(`${model.id} has no provider configured. You were not charged.`, "server_error"), 503);
    if (!paymentHeader && !creditHeader) return quote("Payment required", claimedPayer);

    // --- Take the money's promise first: nothing reaches a provider until this block succeeds. ---
    // A prepaid or borrowed balance goes first, then x402.
    let funding: Funding | undefined;
    let pricing = model.pricing;
    let spreadBps = env.SPREAD_BPS;
    if (creditHeader) {
      const auth = await parseCreditAuth(creditHeader, raw);
      if (!auth && !paymentHeader) return c.json(errorBody("Credit authorization is invalid or expired", "payment_error"), 401);
      if (auth) {
        spreadBps = await spreadFor(auth.payer);
        const held = priceFor(pricing, spreadBps);
        if (!(await store.reservePayment({ id: auth.id, payer: auth.payer, asset: "credit", amount: held }))) return c.json(errorBody("This authorization was already used", "payment_error"), 409);
        let took = await store.takeCredit(auth.payer, held);
        if (!took) {
          await indexer.poolNow(); // the caller may have borrowed seconds ago
          took = await store.takeCredit(auth.payer, held);
        }
        if (took) funding = { kind: "credit", id: auth.id, payer: auth.payer, held };
        else {
          await store.releasePayment(auth.id);
          if (!paymentHeader) return quote("Not enough prepaid balance for this call", auth.payer);
        }
      }
    }
    if (!funding) {
      if (!canCharge) return c.json(errorBody("This gateway has no PAY_TO_ADDRESS and facilitator configured, so it cannot take payments.", "server_error"), 503);
      let payment: Payment;
      try { payment = await parsePayment(paymentHeader!, payTo, env.UPSTREAM_TIMEOUT_MS); }
      catch (e) { if (e instanceof PaymentError) return quote(e.message, claimedPayer); throw e; }

      // The discount follows the wallet that signed, whatever the headers claim.
      spreadBps = await spreadFor(payment.payer);
      const covered = catalog.payablePricing(model).find((p) => payment.amount >= walletPriceFor(p, spreadBps));
      if (!covered) return quote("Payment is below the current quote", payment.payer);
      pricing = covered;

      if ((await store.recentUnpaid(payment.payer)) >= MAX_UNPAID) return c.json(errorBody("This wallet's payments failed too often today. Try again tomorrow.", "payment_error"), 403);
      if (!(await store.reservePayment({ id: payment.id, payer: payment.payer, asset: payment.asset.address, amount: payment.amount }))) {
        return c.json(errorBody("This payment was already used", "payment_error"), 409);
      }
      let landed: Hex | null;
      try {
        landed = await processor.accept(payment);
        if (!landed && !(await processor.coversPending(payment, await store.pendingTotal(payment.payer, payment.asset.address)))) {
          throw new PaymentError("Wallet balance does not cover its calls in progress");
        }
      } catch (e) {
        await store.releasePayment(payment.id);
        if (e instanceof PaymentError) return quote(e.message, payment.payer);
        if (e instanceof FacilitatorsDown) return c.json(errorBody(e.message, "server_error"), 503);
        throw e;
      }
      funding = { kind: "x402", payment, landed };
    }

    const call: Call = { req, model, pricing, spreadBps, funding, promptEstimate: bound.prompt };
    let result;
    try {
      result = await callUpstream(routes, req, bound.completion, maxPrice(ratesFor(pricing, bound.prompt), spreadBps), env.UPSTREAM_TIMEOUT_MS, fetcher);
    } catch (e) {
      await cancel(funding);
      if (e instanceof UpstreamError) return c.json(errorBody(`${e.message} ${afterFailure(funding)}`, e.status === 400 ? "invalid_request_error" : "server_error"), e.status);
      throw e;
    }
    const withheld = () => quote("Payment could not be confirmed, so the answer was withheld. If it still reaches Ink, send the same payment again within 10 minutes to use it.", fundingPayer(funding), { paymentMayLand: true });
    if (result.stream) {
      // A streamed answer cannot be taken back, so the money is collected once the provider starts answering and before any of it is sent.
      if (funding.kind === "x402") {
        funding.landed ??= await collect(funding.payment);
        if (!funding.landed) {
          result.stop();
          return withheld();
        }
        await tryTo(`mark ${funding.payment.id} settled`, store.markPayment(funding.payment.id, "settled"));
      }
      return streamAnswer(call, result.chunks, result.attempts);
    }

    const usage = readUsage(result.body);
    const settled = await finalize(call, usage, JSON.stringify(result.body.choices), result.attempts, randomUUID());
    if (!settled) return withheld();
    setReceiptHeaders(c, settled);
    return c.json({ ...result.body, model: model.id });
  });

  const fundingPayer = (f: Funding) => (f.kind === "x402" ? f.payment.payer : f.payer);

  const afterFailure = (f: Funding) =>
    (f.kind === "x402" && f.landed ? "Your payment is on Ink and has not been used: send it again within 10 minutes." : "You were not charged.");
  /** For bookkeeping once the money has moved: a storage hiccup must not cost the caller their answer. */
  const tryTo = (what: string, work: Promise<unknown>) => work.catch((e) => console.error(`[gateway] could not ${what}:`, e));

  async function cancel(f: Funding): Promise<void> {
    if (f.kind === "credit") await store.returnCredit(f.payer, f.held);
    await store.releasePayment(f.kind === "x402" ? f.payment.id : f.id);
  }

  /** Moves the money. Null means it did not go through, so the answer must be withheld. */
  async function collect(payment: Payment): Promise<Hex | null> {
    const txHash = await processor.settle(payment);
    if (txHash) return txHash;
    if (await processor.payerAtFault(payment)) await store.recordFailed({ payer: payment.payer, asset: payment.asset.address, amount: payment.amount });
    await store.releasePayment(payment.id);
    return null;
  }

  /** Undoes the charge for a stream that broke off, and says so. Money already on Ink comes back as prepaid balance. */
  async function refundStream(f: Funding): Promise<string> {
    if (f.kind === "credit") {
      await cancel(f);
      return afterFailure(f);
    }
    const { id, payer, amount } = f.payment;
    try {
      await store.deposit(`refund:${id}`, payer, amount, "refund");
      return `The $${formatAtomic(amount)} you paid was added to your prepaid balance.`;
    } catch (e) {
      console.error(`[gateway] PAID BUT NOT REFUNDED: ${payer} ${formatAtomic(amount)} ${f.landed}`, e);
      return `Your payment (${f.landed}) could not be returned to your prepaid balance. Keep that transaction hash.`;
    }
  }

  /** Charges for a call that succeeded and signs its receipt. Null means the payment did not go through. */
  async function finalize(call: Call, usage: Usage | undefined, output: string, attempts: number, receiptId: string): Promise<{ receipt: InferenceReceipt; paymentResponse?: string } | null> {
    const { model, pricing, spreadBps, funding } = call;
    const tokens = usage ?? { prompt: call.promptEstimate, completion: estimateTokens(output) };
    const wholesale = wholesalePico(pricing, tokens.prompt, tokens.completion);
    const metered = chargeAtomic(wholesale, spreadBps);
    let charged: bigint;
    let txHash: Hex | null = null;
    let paymentResponse: string | undefined;

    if (funding.kind === "x402") {
      const { payment } = funding;
      txHash = funding.landed ?? (await collect(payment));
      if (!txHash) return null;
      charged = payment.amount;
      await tryTo(`mark ${payment.id} settled`, store.markPayment(payment.id, "settled"));
      paymentResponse = encodePaymentResponseHeader({ success: true, transaction: txHash, network: INK_NETWORK, payer: payment.payer, amount: charged.toString() });
    } else {
      charged = metered < funding.held ? metered : funding.held;
      if (funding.held > charged) await tryTo(`return ${formatAtomic(funding.held - charged)} to ${funding.payer}`, store.returnCredit(funding.payer, funding.held - charged));
      await tryTo(`mark ${funding.id} settled`, store.markPayment(funding.id, "settled"));
    }

    const body: ReceiptBody = {
      version: 1, receipt_id: receiptId, network: INK_NETWORK, tx_hash: txHash, settlement: funding.kind,
      asset: funding.kind === "x402" ? funding.payment.asset.address : USDC.address, payer: fundingPayer(funding), model: model.id, tier: model.tier,
      tokens: { ...tokens, total: tokens.prompt + tokens.completion }, usage_source: usage ? "upstream" : "estimated",
      pricing: { wholesale_usd: formatPicoUsd(wholesale), spread_bps: spreadBps, metered_usdc: formatAtomic(metered), charged_usdc: formatAtomic(charged) },
      failover_attempts: attempts, timestamp_utc: new Date().toISOString(), signer: signer.address,
    };
    const receipt: InferenceReceipt = { ...body, signature: await signer.signMessage({ message: receiptMessage(body) }) };
    await tryTo(`store receipt ${receiptId}`, store.saveReceipt(receipt, charged));
    return { receipt, paymentResponse };
  }

  function setReceiptHeaders(c: Context, { receipt, paymentResponse }: { receipt: InferenceReceipt; paymentResponse?: string }) {
    c.header("X-Inference-Receipt", JSON.stringify(receipt));
    c.header("X-Receipt-Id", receipt.receipt_id);
    if (paymentResponse) c.header("PAYMENT-RESPONSE", paymentResponse);
  }

  /**
   * Headers go out before the token counts exist, so a stream carries X-Receipt-Id up front and the
   * signed receipt as an SSE comment before [DONE]. OpenAI clients ignore comments.
   * If the reader hangs up, the call still runs to completion.
   */
  function streamAnswer(call: Call, chunks: AsyncGenerator<Chunk>, attempts: number): Response {
    const receiptId = randomUUID();
    const encoder = new TextEncoder();
    let open = true;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (text: string) => { if (open) controller.enqueue(encoder.encode(text)); };
        void (async () => {
          let usage: Usage | undefined;
          let output = "";
          try {
            for await (const chunk of chunks) {
              usage = readUsage(chunk) ?? usage;
              const choices = (chunk.choices ?? []) as { delta?: unknown }[];
              if (choices.length === 0 && !call.req.stream_options?.include_usage) continue;
              for (const choice of choices) output += JSON.stringify(choice.delta ?? "");
              send(`data: ${JSON.stringify({ ...chunk, model: call.model.id })}\n\n`);
            }
          } catch (e) {
            console.warn(`[gateway] stream failed: ${(e as Error).message}`);
            send(`data: ${JSON.stringify(errorBody(`The provider failed mid-answer. ${await refundStream(call.funding)}`, "server_error"))}\n\n`);
            return;
          }
          const settled = await finalize(call, usage, output, attempts, receiptId);
          if (settled?.paymentResponse) send(`: payment-response ${settled.paymentResponse}\n\n`);
          if (settled) send(`: x-inference-receipt ${JSON.stringify(settled.receipt)}\n\n`);
          send("data: [DONE]\n\n");
        })()
          .catch((e) => console.error("[gateway] stream finalize:", e))
          .finally(() => { if (open) { open = false; controller.close(); } });
      },
      cancel() { open = false; },
    });
    return new Response(stream, {
      headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no", "X-Receipt-Id": receiptId },
    });
  }

  return app;
}
