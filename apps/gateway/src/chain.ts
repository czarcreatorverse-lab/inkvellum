import { erc20Abi, ink } from "@vellum-ink/config";
import { createPublicClient, fallback, http, type Address, type PublicClient } from "viem";
import type { Env } from "./env";

export type InkClient = Pick<PublicClient, "readContract" | "getTransactionReceipt" | "getLogs" | "getBlockNumber" | "getBlock" | "simulateContract" | "waitForTransactionReceipt">;

export const inkTransport = (env: Env) => fallback(env.INK_RPC_URL.map((url) => http(url, { timeout: 8_000, retryCount: 1 })));

export const createInkClient = (env: Env): InkClient => createPublicClient({ chain: ink, transport: inkTransport(env) });

/** Whether a wallet holds enough $VLM for the 0% spread. Cached for 60s; an RPC failure means no discount. */
export function createHolderCheck(env: Env, client: InkClient) {
  const token = env.VLM_TOKEN_ADDRESS;
  const threshold = BigInt(env.VLM_HOLDER_THRESHOLD) * 10n ** BigInt(env.VLM_TOKEN_DECIMALS);
  const cache = new Map<string, { holder: boolean; expires: number }>();

  return async (wallet: Address | undefined): Promise<boolean> => {
    if (!token || !wallet) return false;
    const key = wallet.toLowerCase();
    const hit = cache.get(key);
    if (hit && hit.expires > Date.now()) return hit.holder;
    try {
      const balance = await client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [wallet] });
      if (cache.size >= 10_000) cache.clear();
      const holder = balance >= threshold;
      cache.set(key, { holder, expires: Date.now() + 60_000 });
      return holder;
    } catch {
      return false;
    }
  };
}
