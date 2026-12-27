import { homedir } from "node:os";
import { join } from "node:path";
import { CREDIT_RULES, INK_RPC_URLS, PAYMENT_ASSETS } from "@vellum-ink/config";
import { getAddress, isAddress, parseUnits, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { VellumClient } from "./client";
import { OnchainCreditLine } from "./credit";
import { Guardrails } from "./guardrails";

/** A typo in a limit must stop the server, not silently remove the limit. */
function usd(name: string, value: string | undefined, fallback: string): bigint {
  const text = value?.trim() || fallback;
  if (!/^\d+(\.\d{1,6})?$/.test(text)) throw new Error(`${name} must be a dollar amount such as 0.25`);
  return parseUnits(text, 6);
}

export function clientFromEnv(env: Record<string, string | undefined> = process.env): VellumClient {
  const key = env.AGENT_PRIVATE_KEY?.trim();
  if (key && !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("AGENT_PRIVATE_KEY must be a 0x-prefixed 32-byte key");
  const signer = env.VELLUM_RECEIPT_SIGNER?.trim();
  if (signer && !isAddress(signer)) throw new Error("VELLUM_RECEIPT_SIGNER must be an address");
  const symbol = env.VELLUM_PAY_WITH?.trim().toUpperCase() || "USDC";
  const asset = PAYMENT_ASSETS.find((a) => a.symbol.replace("₮", "T") === symbol);
  if (!asset) throw new Error("VELLUM_PAY_WITH must be USDC or USDT0");
  const pool = env.VELLUM_CREDIT_POOL_ADDRESS?.trim();
  if (pool && !isAddress(pool)) throw new Error("VELLUM_CREDIT_POOL_ADDRESS must be an address");
  const auto = env.VELLUM_AUTO_BORROW?.trim().toLowerCase() || "false";
  if (auto !== "true" && auto !== "false") throw new Error("VELLUM_AUTO_BORROW must be true or false");
  if (auto === "true" && !(pool && key)) throw new Error("VELLUM_AUTO_BORROW needs VELLUM_CREDIT_POOL_ADDRESS and AGENT_PRIVATE_KEY");
  const chunk = usd("AUTO_BORROW_CHUNK_USD", env.AUTO_BORROW_CHUNK_USD, "5");
  if (chunk < CREDIT_RULES.minDraw) throw new Error("AUTO_BORROW_CHUNK_USD must be at least 1");
  const rpcUrls = env.INK_RPC_URL?.split(",").map((u) => u.trim()).filter(Boolean) ?? [];
  return new VellumClient({
    credit: pool && key ? new OnchainCreditLine(getAddress(pool), privateKeyToAccount(key as Hex), rpcUrls.length ? rpcUrls : INK_RPC_URLS) : undefined,
    maxBorrow: usd("MAX_BORROW_USD", env.MAX_BORROW_USD, "5"),
    autoBorrow: auto === "true" ? { chunk, termDays: 7 } : undefined,
    gatewayUrl: env.VELLUM_GATEWAY_URL?.trim() || "http://localhost:8787",
    privateKey: key ? (key as Hex) : undefined,
    receiptSigner: signer ? getAddress(signer) : undefined,
    asset: asset,
    guardrails: new Guardrails(
      { maxPerCall: usd("MAX_USD_PER_CALL", env.MAX_USD_PER_CALL, "0.25"), maxPerDay: usd("MAX_USD_PER_DAY", env.MAX_USD_PER_DAY, "5") },
      env.VELLUM_LEDGER_PATH?.trim() || join(homedir(), ".vellum-ink", "ledger.json"),
    ),
  });
}
