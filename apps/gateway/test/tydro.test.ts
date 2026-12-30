import { TYDRO_POOL, TYDRO_VARIABLE_DEBT_USDC, USDC, type AgentCreditReply, type PoolCreditReply, type TydroDelegation } from "@inkvellum/config";
import { BaseError, getAddress, maxUint256, type Hex } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Indexer } from "../src/indexer";
import { setup } from "./helpers";

vi.spyOn(console, "error").mockImplementation(() => {});
const SPONSOR = getAddress("0x3333333333333333333333333333333333333333");
const AGENT = getAddress("0x5555555555555555555555555555555555555555");
const OTHER = getAddress("0x6666666666666666666666666666666666666666");
const POOL = getAddress("0x4444444444444444444444444444444444444444");

let t: Awaited<ReturnType<typeof setup>>;
let chain: Record<string, unknown>;
const mockChain = () => t.client.readContract.mockImplementation((async (a: { address: string; functionName: string; args: unknown[] }) => {
  if (a.functionName === "borrowAllowance") expect([a.address, a.args]).toEqual([TYDRO_VARIABLE_DEBT_USDC, [SPONSOR, AGENT]]);
  return chain[a.functionName];
}) as never);
beforeEach(async () => {
  chain = {
    borrowAllowance: 25_000_000n, balanceOf: 40_000_000n, getReserveData: { currentVariableBorrowRate: 63n * 10n ** 24n },
    getUserAccountData: [200n * 10n ** 8n, 40n * 10n ** 8n, 130n * 10n ** 8n, 8_800n, 8_500n, 44n * 10n ** 17n],
  };
  t = await setup({ TYDRO_CREDIT_START_BLOCK: "10" });
  mockChain();
});
const get = async <T>(path: string) => (await (await t.app.request(path)).json()) as T;
const both = `delegator=${SPONSOR.toLowerCase()}&agent=${AGENT.toLowerCase()}`;

describe("Tydro delegation", () => {
  it("reads allowance, health, debt and the live rate", async () => {
    expect(await get<TydroDelegation>(`/v1/credit/tydro?${both}`)).toMatchObject({
      mode: "tydro-delegation", pool: TYDRO_POOL, delegator: SPONSOR, agent: AGENT, borrowAllowanceUsd: "25", effectiveLimitUsd: "25",
      availableBorrowsUsd: "130.00", totalCollateralUsd: "200.00", totalDebtUsd: "40.00", usdcDebtUsd: "40", healthFactor: 4.4, usdcBorrowApr: 0.063,
    });
  });
  it("limits borrowing to what the collateral supports, and shows no debt as null", async () => {
    chain.borrowAllowance = maxUint256;
    expect(await get(`/v1/credit/tydro?${both}`)).toMatchObject({ effectiveLimitUsd: "130" });
    chain.getUserAccountData = [0n, 0n, 0n, 0n, 0n, maxUint256];
    expect(await get(`/v1/credit/tydro?${both}`)).toMatchObject({ effectiveLimitUsd: "0", healthFactor: null });
  });
  it("answers without an inkVellum pool instead of 503", async () => {
    const pool = await get<PoolCreditReply>("/v1/credit/pool");
    expect(pool).toEqual({ mode: "tydro-delegation", pool: TYDRO_POOL, usdcBorrowApr: 0.063, inkVellumPoolLive: false });
    const agent = await get<AgentCreditReply>(`/v1/credit/agent/${AGENT}?delegator=${SPONSOR}`);
    expect(agent).toMatchObject({ mode: "tydro-delegation", inkVellumPoolLive: false, score: { total: 0 }, tydro_loans: [], tydro: { borrowAllowanceUsd: "25" } });
  });
  it("keeps the inkVellum pool's own answers when one is deployed", async () => {
    t = await setup({ INKVELLUM_CREDIT_POOL_ADDRESS: POOL, INKVELLUM_CREDIT_POOL_DEPLOY_BLOCK: "10" });
    Object.assign(chain, { totalAssets: 5_000_000n, idleAssets: 5_000_000n, lent: 0n, reserveFree: 0n });
    mockChain();
    expect(await get("/v1/credit/pool")).toMatchObject({ mode: "inkvellum-pool", inkVellumPoolLive: true, pool: POOL, tvl_usd: "5.000000", usdcBorrowApr: 0.063 });
  });
  it("refuses bad addresses, and says so when Ink cannot be read", async () => {
    for (const q of ["", `?delegator=${SPONSOR}`, `?delegator=nope&agent=${AGENT}`]) expect((await t.app.request(`/v1/credit/tydro${q}`)).status).toBe(400);
    expect((await t.app.request(`/v1/credit/agent/${AGENT}?delegator=nope`)).status).toBe(400);
    t.client.readContract.mockRejectedValue(new BaseError("rpc down"));
    expect((await t.app.request(`/v1/credit/tydro?${both}`)).status).toBe(502);
    expect(await get("/v1/credit/pool")).toMatchObject({ usdcBorrowApr: null });
  });
  it("scores only what the borrower itself repaid, once", async () => {
    let n = 0;
    const log = (name: "Borrow" | "Repay", args: object, blockNumber: bigint) => ({ name, args: { reserve: USDC.address, amount: 50_000_000n, ...args }, blockNumber, logIndex: n++, transactionHash: `0x${n.toString(16).padStart(64, "0")}` as Hex });
    const logs = [
      log("Borrow", { user: AGENT, onBehalfOf: SPONSOR }, 100n), log("Borrow", { user: OTHER, onBehalfOf: OTHER }, 101n),
      log("Repay", { user: SPONSOR, repayer: OTHER }, 102n), log("Repay", { user: SPONSOR, repayer: AGENT }, 900n),
    ];
    t.client.getLogs.mockImplementation(async (f) => {
      const q = f as { address: string; event: { name: string }; args: object; fromBlock: bigint; toBlock: bigint };
      expect([q.address, q.args]).toEqual([TYDRO_POOL, { reserve: USDC.address }]);
      return logs.filter((l) => l.name === q.event.name && l.blockNumber >= q.fromBlock && l.blockNumber <= q.toBlock);
    });
    t.client.getBlock.mockImplementation(async ({ blockNumber }) => ({ timestamp: 1_790_000_000n + blockNumber * 1_000n }));
    const indexer = new Indexer(t.env, t.client as never, t.store);
    await indexer.syncTydro();
    await indexer.syncTydro();
    expect((await t.store.poolEvents()).map((e) => e.type).sort()).toEqual(["TydroBorrow", "TydroRepay"]);
    const agent = await get<AgentCreditReply>(`/v1/credit/agent/${AGENT}`);
    expect(agent.tydro_loans).toMatchObject([{ delegator: SPONSOR, principal_usd: "50.000000", qualified: true }]);
    expect(agent.score.components.find((c) => c.key === "capital_at_risk")!.points).toBe(30);
  });
});
