import { isAddressEqual, recoverMessageAddress, type Address, type Hex } from "viem";
import type { Tier } from "./models";

export interface ReceiptBody {
  version: 1;
  receipt_id: string;
  network: "eip155:57073";
  /** Settlement transaction. Null when the call was paid from a prepaid balance. */
  tx_hash: Hex | null;
  settlement: "x402" | "credit";
  asset: Address;
  payer: Address;
  model: string;
  tier: Tier;
  tokens: { prompt: number; completion: number; total: number };
  /** "estimated" only if the provider omitted its usage figures. */
  usage_source: "upstream" | "estimated";
  pricing: {
    /** Cost of the metered tokens at provider rates. */
    wholesale_usd: string;
    spread_bps: number;
    /** Metered cost plus spread. */
    metered_usdc: string;
    /** What was actually taken. For x402 "exact" payments this is the signed quote. */
    charged_usdc: string;
  };
  failover_attempts: number;
  timestamp_utc: string;
  signer: Address;
}
export interface InferenceReceipt extends ReceiptBody {
  signature: Hex;
}

/** JSON with sorted keys and no whitespace. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export const RECEIPT_HEADING = "inkVellum receipt v1";
/** Receipts issued before the project was renamed were signed under this line. It must never change, or they stop verifying. */
export const LEGACY_RECEIPT_HEADING = "Vellum Ink receipt v1";

/** The EIP-191 message that is signed: a heading, then every field except `signature`. */
export function receiptMessage(receipt: ReceiptBody | InferenceReceipt, heading = RECEIPT_HEADING): string {
  const { signature: _omit, ...body } = receipt as InferenceReceipt;
  return `${heading}\n${canonicalJson(body)}`;
}

export type ReceiptCheck = { valid: true; signer: Address } | { valid: false; reason: string };

/**
 * `trustedSigner` is the router's published key. Without pinning it, a valid signature
 * only proves that *someone* signed, so it is required.
 */
export async function verifyReceipt(receipt: InferenceReceipt, trustedSigner: Address): Promise<ReceiptCheck> {
  try {
    for (const heading of [RECEIPT_HEADING, LEGACY_RECEIPT_HEADING]) {
      const signer = await recoverMessageAddress({ message: receiptMessage(receipt, heading), signature: receipt.signature });
      if (isAddressEqual(signer, trustedSigner)) return { valid: true, signer };
    }
    return { valid: false, reason: "Not signed by inkVellum, or altered after signing" };
  } catch {
    return { valid: false, reason: "Malformed receipt or signature" };
  }
}
