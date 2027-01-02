import { formatUnits, type Address, type Hex } from "viem";
import { formatAtomic } from "./pricing";

/** Spending counts from here on. There is deliberately no end date. */
export const REWARDS_START_ISO = "2027-01-02T18:00:00Z";
export const REWARDS_START = Date.parse(REWARDS_START_ISO) / 1000;
/** The gateway's payment address, as published in its /.well-known/x402.json. */
export const REWARDS_PAY_TO: Address = "0x6C1164acB12dC61d6C8893cD036FC7FB96F1504c";
export const REWARDS_PRIZES = [
  { rank: 1, amountUsd: 100, asset: "USDC" },
  { rank: 2, amountUsd: 60, asset: "USDC" },
  { rank: 3, amountUsd: 40, asset: "USDC" },
] as const;
/** The team's own wallets: the test agent and the settler. */
export const REWARDS_EXCLUDED: readonly Address[] = ["0x694a39dff324b12b6547ff7575a0f16bd78a0793", "0x64e2496cda3eb1bfbe12fc0222a5e6bbdf6046fa"];

/** One stablecoin transfer to the payment address. `value` is in units of 1e-6 USD, as a string so that it survives JSON. */
export interface RewardTransfer { asset: "usdc" | "usdt0"; from: Address; value: string; block: number; logIndex: number; tx: Hex }

export interface Spender {
  rank: number; wallet: Address;
  /** Exact, in units of 1e-6 USD. */
  totalRaw: string; totalUsd: string; totalUsdDisplay: string; usdcUsd: string; usdt0Usd: string;
  callCount: number; lastTxHash: Hex; lastBlock: number;
}
export interface RewardEntry extends Spender { lastTimestamp: string; /** Null until the $VLM token is set, or if its balance could not be read. */ holdsVlm: boolean | null }

/** GET /api/rewards on the website. */
export interface RewardsResponse {
  status: "upcoming" | "live"; startIso: string; updatedAt: string; payTo: Address; vlmConfigured: boolean; prizes: typeof REWARDS_PRIZES;
  summary: { totalSpendUsd: string; totalCalls: number; uniqueWallets: number };
  entries: RewardEntry[];
}

/** Whole cents, rounded down, so that no one appears to have spent more than they did. */
const cents = (units: bigint) => { const [whole, part = ""] = formatUnits(units / 10_000n, 2).split("."); return `${whole}.${part.padEnd(2, "0")}`; };

/** Ranks wallets by what they paid. Whoever's last payment came first wins a tie. Integer maths only. */
export function rankSpenders(transfers: readonly RewardTransfer[], excluded: readonly string[]): { summary: RewardsResponse["summary"]; spenders: Spender[] } {
  const skip = new Set(excluded.map((a) => a.toLowerCase()));
  const wallets = new Map<string, { wallet: Address; usdc: bigint; usdt0: bigint; calls: number; last: RewardTransfer }>();
  let [total, calls] = [0n, 0];
  for (const t of transfers) {
    const value = BigInt(t.value);
    const key = t.from.toLowerCase();
    // Anyone can emit a zero-value transfer in another wallet's name, so those are not payments.
    if (value === 0n || skip.has(key)) continue;
    const w = wallets.get(key) ?? { wallet: t.from, usdc: 0n, usdt0: 0n, calls: 0, last: t };
    w[t.asset] += value;
    w.calls++;
    if (t.block > w.last.block || (t.block === w.last.block && t.logIndex > w.last.logIndex)) w.last = t;
    wallets.set(key, w);
    total += value;
    calls++;
  }
  const ranked = [...wallets.values()].map((w) => ({ ...w, total: w.usdc + w.usdt0 }))
    .sort((a, b) => (a.total === b.total ? a.last.block - b.last.block || a.last.logIndex - b.last.logIndex : a.total > b.total ? -1 : 1));
  return {
    summary: { totalSpendUsd: formatAtomic(total), totalCalls: calls, uniqueWallets: wallets.size },
    spenders: ranked.map((w, i) => ({
      rank: i + 1, wallet: w.wallet, totalRaw: w.total.toString(), totalUsd: formatAtomic(w.total), totalUsdDisplay: cents(w.total), usdcUsd: formatAtomic(w.usdc), usdt0Usd: formatAtomic(w.usdt0),
      callCount: w.calls, lastTxHash: w.last.tx, lastBlock: w.last.block,
    })),
  };
}
