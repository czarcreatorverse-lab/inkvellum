import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CREDIT_RULES, INK_RPC_URLS, PAYMENT_ASSETS } from "@inkvellum/config";
import { getAddress, isAddress, parseUnits, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { InkVellumClient, type CreditRail } from "./client";
import { OnchainCreditLine } from "./credit";
import { Guardrails } from "./guardrails";
import { OnchainTydroLine } from "./tydro";

/** A typo in a limit must stop the server, not silently remove the limit. */
function usd(name: string, value: string | undefined, fallback: string): bigint {
  const text = value?.trim() || fallback;
  if (!/^\d+(\.\d{1,6})?$/.test(text)) throw new Error(`${name} must be a dollar amount such as 0.25`);
  return parseUnits(text, 6);
}

/** Reads INKVELLUM_<name>, or VELLUM_<name> as it was called up to 0.2.0, so an upgrade never drops a setting such as a pinned signer. */
const setting = (env: Record<string, string | undefined>, name: string) => env[`INKVELLUM_${name}`]?.trim() || env[`VELLUM_${name}`]?.trim();

/** Keeps using the record from before the rename if there is one: starting afresh would reset the daily limit and forget loans. */
export function defaultLedgerPath(home = homedir()): string {
  const [current, old] = [".inkvellum", ".vellum-ink"].map((dir) => join(home, dir, "ledger.json")) as [string, string];
  return !existsSync(current) && existsSync(old) ? old : current;
}

export function clientFromEnv(env: Record<string, string | undefined> = process.env): InkVellumClient {
  const key = env.AGENT_PRIVATE_KEY?.trim();
  if (key && !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("AGENT_PRIVATE_KEY must be a 0x-prefixed 32-byte key");
  const signer = setting(env, "RECEIPT_SIGNER");
  if (signer && !isAddress(signer)) throw new Error("INKVELLUM_RECEIPT_SIGNER must be an address");
  const symbol = setting(env, "PAY_WITH")?.toUpperCase() || "USDC";
  const asset = PAYMENT_ASSETS.find((a) => a.symbol.replace("₮", "T") === symbol);
  if (!asset) throw new Error("INKVELLUM_PAY_WITH must be USDC or USDT0");
  const pool = setting(env, "CREDIT_POOL_ADDRESS");
  if (pool && !isAddress(pool)) throw new Error("INKVELLUM_CREDIT_POOL_ADDRESS must be an address");
  const delegator = env.TYDRO_DELEGATOR_ADDRESS?.trim();
  if (delegator && !isAddress(delegator)) throw new Error("TYDRO_DELEGATOR_ADDRESS must be an address");
  if (delegator && key && privateKeyToAccount(key as Hex).address === getAddress(delegator)) throw new Error("TYDRO_DELEGATOR_ADDRESS must be the sponsor's wallet, not the agent's own");
  const rail = (env.CREDIT_RAIL?.trim().toLowerCase() || (delegator ? "tydro" : "inkvellum-pool")) as CreditRail;
  if (!["tydro", "inkvellum-pool", "auto"].includes(rail)) throw new Error("CREDIT_RAIL must be tydro, inkvellum-pool or auto");
  if (rail === "tydro" && !delegator) throw new Error("CREDIT_RAIL=tydro needs TYDRO_DELEGATOR_ADDRESS");
  if (rail === "inkvellum-pool" && env.CREDIT_RAIL?.trim() && !pool) throw new Error("CREDIT_RAIL=inkvellum-pool needs INKVELLUM_CREDIT_POOL_ADDRESS");
  const auto = setting(env, "AUTO_BORROW")?.toLowerCase() || "false";
  if (auto !== "true" && auto !== "false") throw new Error("INKVELLUM_AUTO_BORROW must be true or false");
  if (auto === "true" && !((pool || delegator) && key)) throw new Error("INKVELLUM_AUTO_BORROW needs AGENT_PRIVATE_KEY, and TYDRO_DELEGATOR_ADDRESS or INKVELLUM_CREDIT_POOL_ADDRESS");
  if (auto === "true" && rail !== "inkvellum-pool" && delegator && symbol !== "USDC") throw new Error("Tydro lends USDC, so INKVELLUM_AUTO_BORROW needs INKVELLUM_PAY_WITH=USDC");
  const chunk = usd("AUTO_BORROW_CHUNK_USD", env.AUTO_BORROW_CHUNK_USD, "5");
  if (chunk < CREDIT_RULES.minDraw) throw new Error("AUTO_BORROW_CHUNK_USD must be at least 1");
  const rpcUrls = env.INK_RPC_URL?.split(",").map((u) => u.trim()).filter(Boolean) ?? [];
  const rpc = rpcUrls.length ? rpcUrls : INK_RPC_URLS;
  return new InkVellumClient({
    credit: pool && key ? new OnchainCreditLine(getAddress(pool), privateKeyToAccount(key as Hex), rpc) : undefined,
    tydro: delegator && key ? new OnchainTydroLine(getAddress(delegator), privateKeyToAccount(key as Hex), rpc) : undefined,
    rail,
    maxBorrow: usd("MAX_BORROW_USD", env.MAX_BORROW_USD, "5"),
    autoBorrow: auto === "true" ? { chunk, termDays: 7 } : undefined,
    gatewayUrl: setting(env, "GATEWAY_URL") || "http://localhost:8787",
    privateKey: key ? (key as Hex) : undefined,
    receiptSigner: signer ? getAddress(signer) : undefined,
    asset: asset,
    guardrails: new Guardrails(
      { maxPerCall: usd("MAX_USD_PER_CALL", env.MAX_USD_PER_CALL, "0.25"), maxPerDay: usd("MAX_USD_PER_DAY", env.MAX_USD_PER_DAY, "5") },
      setting(env, "LEDGER_PATH") || defaultLedgerPath(),
    ),
  });
}
