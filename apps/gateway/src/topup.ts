import { formatAtomic, INK_NETWORK } from "@vellum-ink/config";
import { encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import type { Context, Hono } from "hono";
import { getAddress, isAddress, parseUnits, type Address, type Hex } from "viem";
import { z } from "zod";
import type { Env } from "./env";
import { buildPaymentRequired, FacilitatorsDown, parsePayment, PaymentError, type Payment, type PaymentProcessor } from "./payments";
import type { Store } from "./store";

/** Below this, the settlement gas is not worth it. */
const MIN_TOPUP = 1_000_000n;
const body = z.object({ amount_usd: z.string().regex(/^\d{1,4}(\.\d{1,6})?$/, 'must be a dollar amount in quotes, such as "5"') });
const error = (message: string, type = "invalid_request_error") => ({ error: { message, type } });

/** Prepaid credits: one x402 payment, then many calls that each deduct only their metered cost. */
export function mountTopUps(app: Hono, { env, store, processor, payTo, canCharge }: { env: Env; store: Store; processor: PaymentProcessor; payTo: Address; canCharge: boolean }) {
  const max = BigInt(env.PREPAID_MAX_USD) * 1_000_000n;

  app.get("/v1/credits/:address", async (c) => {
    const address = c.req.param("address");
    if (!isAddress(address, { strict: false })) return c.json(error("Not an address"), 400);
    return c.json({ address: getAddress(address), balance_usd: formatAtomic(await store.creditBalance(address)), max_prepaid_usd: formatAtomic(max) });
  });

  app.post("/v1/credits/topup", async (c) => {
    if (max === 0n) return c.json(error("This gateway does not sell prepaid credits"), 403);
    const parsed = body.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json(error(z.prettifyError(parsed.error)), 400);
    const amount = parseUnits(parsed.data.amount_usd, 6);
    if (amount < MIN_TOPUP || amount > max) return c.json(error(`Top up between $1 and $${env.PREPAID_MAX_USD}`), 400);

    const quote = (reason: string) => {
      const required = buildPaymentRequired({
        url: `${env.GATEWAY_PUBLIC_URL}/v1/credits/topup`, amount, payTo, error: reason, description: `$${formatAtomic(amount)} of prepaid Vellum Ink inference`,
        extensions: { vellum: { maxAmountUsd: formatAtomic(amount), maxPrepaidUsd: formatAtomic(max) } },
      });
      return c.json(required, 402, { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(required), "Cache-Control": "no-store" });
    };
    const header = c.req.header("payment-signature") ?? c.req.header("x-payment");
    if (!header) return quote("Payment required");
    if (!canCharge) return c.json(error("This gateway cannot take payments yet", "server_error"), 503);

    let payment: Payment;
    try { payment = await parsePayment(header, payTo, 60_000); }
    catch (e) { if (e instanceof PaymentError) return quote(e.message); throw e; }
    if (payment.amount !== amount) return quote("The payment does not match the amount requested");
    if ((await store.creditBalance(payment.payer)) + amount > max) return c.json(error(`A wallet can hold at most $${env.PREPAID_MAX_USD} by topping up. You were not charged.`), 409);
    if (!(await store.reservePayment({ id: payment.id, payer: payment.payer, asset: payment.asset.address, amount }))) return c.json(error("This payment was already used", "payment_error"), 409);

    let tx: Hex | null;
    try {
      await processor.verify(payment);
      tx = await processor.settle(payment);
    } catch (e) {
      // An earlier attempt may have moved the money and then lost its answer. Honour it.
      tx = e instanceof PaymentError ? await processor.findSettlement(payment) : null;
      if (!tx) {
        await store.releasePayment(payment.id);
        if (e instanceof PaymentError) return quote(e.message);
        if (e instanceof FacilitatorsDown) return c.json(error(e.message, "server_error"), 503);
        throw e;
      }
    }
    if (!tx) {
      await store.releasePayment(payment.id);
      return quote("The payment could not be settled. If it reaches the chain later, send the same payment again to claim it.");
    }
    return credit(c, payment, amount, tx);
  });

  async function credit(c: Context, payment: Payment, amount: bigint, tx: Hex) {
    try {
      await store.deposit(`topup:${payment.id}`, payment.payer, amount, "topup");
      await store.markPayment(payment.id, "settled");
    } catch (e) {
      console.error(`[gateway] PAID BUT NOT CREDITED: ${payment.payer} ${formatAtomic(amount)} ${tx}`, e);
      await store.releasePayment(payment.id).catch(() => {}); // so that sending it again claims the credit
      return c.json(error(`Your payment settled (${tx}) but could not be recorded. Send the same payment again within 5 minutes, or keep that transaction hash.`, "server_error"), 500);
    }
    c.header("PAYMENT-RESPONSE", encodePaymentResponseHeader({ success: true, transaction: tx, network: INK_NETWORK, payer: payment.payer, amount: amount.toString() }));
    return c.json({ address: payment.payer, credited_usd: formatAtomic(amount), balance_usd: formatAtomic(await store.creditBalance(payment.payer)), tx_hash: tx });
  }
}
