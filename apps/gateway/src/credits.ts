import { creditMessage } from "@vellum-ink/config";
import { getAddress, verifyMessage, type Address, type Hex } from "viem";
import { z } from "zod";

/** Spending a prepaid balance needs a wallet signature over the exact request: X-Payer-Address alone proves nothing. */
const MAX_AGE_MS = 5 * 60_000;

const header = z.object({
  address: z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform((v) => getAddress(v)),
  issuedAt: z.number().int(),
  nonce: z.string().min(8).max(80),
  signature: z.string().regex(/^0x[0-9a-fA-F]+$/).transform((v) => v as Hex),
});

export async function parseCreditAuth(value: string, rawBody: string): Promise<{ id: string; payer: Address } | null> {
  try {
    const auth = header.parse(JSON.parse(Buffer.from(value, "base64").toString("utf8")));
    if (Math.abs(Date.now() - auth.issuedAt) > MAX_AGE_MS) return null;
    const ok = await verifyMessage({ address: auth.address, message: creditMessage(rawBody, auth.issuedAt, auth.nonce), signature: auth.signature });
    return ok ? { id: `credit:${auth.address}:${auth.nonce}`.toLowerCase(), payer: auth.address } : null;
  } catch {
    return null;
  }
}
