import { BRAND } from "@inkvellum/config";
import { getAddress, isAddress, type Address } from "viem";

// NEXT_PUBLIC_ values are inlined at build time, so each must be named in full.
const vercelHost = process.env.VERCEL_PROJECT_PRODUCTION_URL; // set by Vercel while building
export const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || (vercelHost ? `https://${vercelHost}` : BRAND.defaultSiteUrl);

const gateway = process.env.NEXT_PUBLIC_GATEWAY_URL || (process.env.NODE_ENV === "production" ? "" : "http://localhost:8787");
/** False when a production build has no gateway: pages then use the prices and examples they ship with. */
export const HAS_GATEWAY = gateway !== "";
export const GATEWAY_URL = (gateway || "https://your-gateway").replace(/\/$/, "");

/** Fetch from the browser, with errors people can read. */
export async function askGateway(path: string, init?: RequestInit): Promise<Response> {
  if (!HAS_GATEWAY) throw new Error("This site is not connected to a gateway yet.");
  try { return await fetch(`${GATEWAY_URL}${path}`, init); } catch { throw new Error("The gateway cannot be reached. Try again shortly."); }
}

const address = (v: string | undefined): Address | undefined => (v && isAddress(v) ? getAddress(v) : undefined);
export const RECEIPT_SIGNER = address(process.env.NEXT_PUBLIC_RECEIPT_SIGNER);
/** Unset until the gateway checks $VLM balances; the site then says the holder rate has not started. */
export const VLM_TOKEN = address(process.env.NEXT_PUBLIC_VLM_TOKEN);
/** Unset until the credit pool is audited and deployed; the page then explains instead of transacting. */
export const CREDIT_POOL = address(process.env.NEXT_PUBLIC_CREDIT_POOL);
export const VAULTS: Record<string, Address | undefined> = {
  USDC: address(process.env.NEXT_PUBLIC_VAULT_USDC),
  "USD₮0": address(process.env.NEXT_PUBLIC_VAULT_USDT0),
};

export const REPO_URL = "https://github.com/czarcreatorverse-lab/inkvellum";
export const NPM_URL = "https://www.npmjs.com/package/@vellum-ink/mcp";
export const X_URL = "https://x.com/usevellumink";
/** INKgentic's own page for its Directory contract. A separate project, not ours. */
export const DIRECTORY_URL = "https://inkgentic.trade/directory";

export const money = (n: number, digits = 2) => n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits });
/** Per-1M prices: cents when whole, more digits when needed. */
export const rate = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4 });
