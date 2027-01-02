import { describe, expect, it } from "vitest";
import { rankSpenders, REWARDS_EXCLUDED, REWARDS_PRIZES, REWARDS_START, type RewardTransfer } from "../src";

const wallet = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as const;
let log = 0;
const pay = (n: number, value: bigint | number, block = 1, asset: RewardTransfer["asset"] = "usdc"): RewardTransfer => ({ asset, from: wallet(n), value: value.toString(), block, logIndex: log++, tx: `0x${block.toString(16).padStart(64, "0")}` });

describe("rewards", () => {
  it("starts at 18:00 UTC on 2 January 2027 with a $200 pool", () => {
    expect(REWARDS_START).toBe(1_798_912_800);
    expect(REWARDS_PRIZES.reduce((t, p) => t + p.amountUsd, 0)).toBe(200);
  });
  it("adds both stablecoins exactly and ranks by the total", () => {
    const huge = 9_007_199_254_740_993n; // past what a float can hold
    const { summary, spenders } = rankSpenders([pay(1, 2_000), pay(2, huge), pay(1, 3_001, 5, "usdt0"), pay(2, 2n, 4)], []);
    expect(spenders.map((s) => [s.rank, s.wallet, s.totalRaw])).toEqual([[1, wallet(2), "9007199254740995"], [2, wallet(1), "5001"]]);
    expect(spenders[1]).toMatchObject({ totalUsd: "0.005001", totalUsdDisplay: "0.00", usdcUsd: "0.002000", usdt0Usd: "0.003001", callCount: 2, lastBlock: 5 });
    expect(summary).toEqual({ totalSpendUsd: "9007199254.745996", totalCalls: 4, uniqueWallets: 2 });
  });
  it("breaks a tie by whose last payment came first", () => {
    expect(rankSpenders([pay(1, 100, 9), pay(2, 100, 7)], []).spenders.map((s) => s.wallet)).toEqual([wallet(2), wallet(1)]);
  });
  it("leaves out team wallets in any letter case, and zero-value transfers made in someone's name", () => {
    const team = REWARDS_EXCLUDED.map((from) => ({ ...pay(1, 5_000), from }));
    const upper = REWARDS_EXCLUDED.map((a) => a.toUpperCase());
    expect(rankSpenders([...team, pay(3, 0)], upper)).toEqual({ summary: { totalSpendUsd: "0.000000", totalCalls: 0, uniqueWallets: 0 }, spenders: [] });
  });
  it("shows cents rounded down", () => {
    expect(rankSpenders([pay(1, 12_349_999)], []).spenders[0]!.totalUsdDisplay).toBe("12.34");
  });
});
