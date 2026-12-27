import { BRAND } from "@vellum-ink/config";
import { getAddress, isAddress, type Address } from "viem";

// NEXT_PUBLIC_ values are inlined at build time, so each must be named in full.
export const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || BRAND.defaultSiteUrl;
export const GATEWAY_URL = (process.env.NEXT_PUBLIC_GATEWAY_URL || "http://localhost:8787").replace(/\/$/, "");

const address = (v: string | undefined): Address | undefined => (v && isAddress(v) ? getAddress(v) : undefined);
export const RECEIPT_SIGNER = address(process.env.NEXT_PUBLIC_RECEIPT_SIGNER);
/** Unset until the credit pool is audited and deployed; the page then explains instead of transacting. */
export const CREDIT_POOL = address(process.env.NEXT_PUBLIC_CREDIT_POOL);
export const VAULTS: Record<string, Address | undefined> = {
  USDC: address(process.env.NEXT_PUBLIC_VAULT_USDC),
  "USD₮0": address(process.env.NEXT_PUBLIC_VAULT_USDT0),
};

export const money = (n: number, digits = 2) => n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits });
/** Per-1M prices: cents when whole, more digits when needed. */
export const rate = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4 });
