import { creditMessage, vouchConsent, type AgentCredit, type PoolCredit } from "@inkvellum/config";
import type { PaymentRequired } from "@x402/core/types";
import { getAddress, zeroAddress, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Indexer } from "../src/indexer";
import { land, chat, payer, setup, sign, TX, VLM } from "./helpers";

vi.spyOn(console, "warn").mockImplementation(() => {});
vi.spyOn(console, "error").mockImplementation(() => {});
const POOL = getAddress("0x3333333333333333333333333333333333333333");
const VAULT = getAddress("0x4444444444444444444444444444444444444444");
const OTHER = getAddress("0x5555555555555555555555555555555555555555");
const agent = payer.address;

let t: Awaited<ReturnType<typeof setup>>;
let logs: { eventName: string; address: string; blockNumber: bigint; logIndex: number; transactionHash: Hex; args: Record<string, unknown> }[];
let chain: Record<string, unknown>;
const add = (eventName: string, args: Record<string, unknown>, blockNumber = 900n, address: string = POOL, transactionHash: Hex = `0x${(logs.length + 1).toString(16).padStart(64, "0")}`) =>
  logs.push({ eventName, address, args, blockNumber, logIndex: logs.length, transactionHash });
const line = { owner: agent, kind: 1, stopped: false, openedAt: 1_800_000_000, sponsor: zeroAddress, limit: 5_000_000n, outstanding: 0n, bond: 5_000_000n, reserve: 0n, shares: 0n, escrow: zeroAddress };

beforeEach(async () => {
  logs = [];
  chain = {
    availableCredit: 0n, ownerOf: agent, lineOf: line, openLoansOf: [], qualifiedLoans: 1n, largeQualifiedLoans: 0n, enrolledAt: 1_800_000_000n, hasCleanRecord: true,
    nonces: 0n, totalAssets: 100_000_000n, idleAssets: 95_000_000n, lent: 5_000_000n, reserveFree: 0n,
  };
  t = await setup({ INKVELLUM_CREDIT_POOL_ADDRESS: POOL, INKVELLUM_CREDIT_POOL_DEPLOY_BLOCK: "10", VAULT_ADDRESSES: VAULT, VAULT_DEPLOY_BLOCK: "10" });
  const token = t.client.readContract.getMockImplementation()!;
  t.client.readContract.mockImplementation((async (a: { address: string; functionName: string }) => (a.address === POOL ? chain[a.functionName] : token(a))) as never);
  // Like the real node: filters by address and event, and refuses wide ranges.
  t.client.getLogs.mockImplementation(async (f) => {
    const q = f as { address: string | string[]; event?: { name: string }; fromBlock: bigint; toBlock: bigint };
    if (q.toBlock - q.fromBlock > 1_000n) throw new Error("block range greater than 1000 max");
    return logs.filter((l) => [q.address].flat().includes(l.address) && (!q.event || q.event.name === l.eventName) && l.blockNumber >= q.fromBlock && l.blockNumber <= q.toBlock);
  });
});

const raw = JSON.stringify(chat);
const auth = async (nonce: string) => {
  const issuedAt = Date.now();
  return { "x-credit-authorization": Buffer.from(JSON.stringify({ address: agent, issuedAt, nonce, signature: await payer.signMessage({ message: creditMessage(raw, issuedAt, nonce) }) })).toString("base64") };
};
const draw = (loanId = 1n, principal = 5_000_000n, block = 900n) => add("InferenceCreditDrawn", { loanId, agent, principal, fee: 11_666n, dueAt: 1_800_700_000n }, block);
const getJson = async <T>(path: string) => (await (await t.app.request(path)).json()) as T;

describe("indexing", () => {
  it("turns a draw into spendable balance on the very next call", async () => {
    expect((await t.post(raw, await auth("nonce-0001"))).status).toBe(402);
    draw(1n, 5_000_000n, 980n);
    await new Promise((r) => setTimeout(r, 550));
    const res = await t.post(raw, await auth("nonce-0002"));
    expect(res.status).toBe(200);
    expect(JSON.parse(res.headers.get("x-inference-receipt")!)).toMatchObject({ settlement: "credit", payer: agent });
  });
  it("credits every event once, and picks up one a lagging node missed", async () => {
    const indexer = new Indexer(t.env, t.client as never, t.store);
    draw();
    add("InferenceCreditFunded", { user: agent, netCreditUsdc: 700n, protocolFeeUsdc: 0n });
    add("InferenceCreditFunded", { user: agent, netCreditUsdc: 30n, protocolFeeUsdc: 3n }, 900n, VAULT);
    for (let i = 0; i < 3; i++) { await indexer.syncPool(); await indexer.syncVaults(); }
    expect(await t.store.creditBalance(agent)).toBe(5_000_730n);
    draw(2n, 1_000_000n, 950n); // block already passed by the cursor
    await indexer.syncPool();
    expect(await t.store.creditBalance(agent)).toBe(6_000_730n);
  });
  it("ignores draws from any other contract", async () => {
    add("InferenceCreditDrawn", { loanId: 1n, agent, principal: 5_000_000n, fee: 1n, dueAt: 1n }, 900n, OTHER);
    await new Indexer(t.env, t.client as never, t.store).syncPool();
    expect(await t.store.creditBalance(agent)).toBe(0n);
  });
  it("walks long histories within the node's range limit, resuming after a failure", async () => {
    const indexer = new Indexer(t.env, t.client as never, t.store);
    t.client.getBlockNumber.mockResolvedValue(5_500n);
    draw(1n, 5n, 20n); draw(2n, 7n, 5_400n);
    const real = t.client.getLogs.getMockImplementation()!;
    let calls = 0;
    t.client.getLogs.mockImplementation(async (f) => { if (++calls === 3) throw new Error("rpc down"); return real(f); });
    await expect(indexer.syncPool()).rejects.toThrow("rpc down");
    expect(await t.store.creditBalance(agent)).toBe(5n);
    await indexer.syncPool();
    expect(await t.store.creditBalance(agent)).toBe(12n);
  });
  it("counts incoming payments only when they were x402", async () => {
    const indexer = new Indexer(t.env, t.client as never, t.store);
    const usdc = "0x2D270e6886d130D724215A266106e6832161EAEd";
    add("LineOpened", { agent, owner: agent, sponsor: zeroAddress, kind: 1, limit: 5_000_000n, selfBacked: 5_000_000n });
    add("Transfer", { from: OTHER, to: agent, value: 5n }, 900n, usdc, TX);
    add("AuthorizationUsed", { authorizer: OTHER, nonce: TX }, 900n, usdc, TX);
    add("Transfer", { from: VAULT, to: agent, value: 5n }, 900n, usdc, `0x${"ee".repeat(32)}`);
    await indexer.syncPool();
    await indexer.syncIncoming();
    expect(await t.store.usage(agent, 0)).toEqual({ paidCalls: 0, distinctPayers: 1 });
  });
  it("needs the deploy block", async () => {
    await expect(setup({ INKVELLUM_CREDIT_POOL_ADDRESS: POOL })).rejects.toThrow(/DEPLOY_BLOCK/);
  });
});

describe("credit endpoints", () => {
  it("hints at available credit in the 402, and only then", async () => {
    const hint = async (headers = {}) => ((await (await t.post(chat, headers)).json()) as PaymentRequired).extensions?.inkvellum_credit;
    expect(await hint({ "x-payer-address": agent })).toBeUndefined();
    chain.availableCredit = 5_000_000n;
    expect(await hint()).toBeUndefined();
    expect(await hint({ "x-payer-address": OTHER })).toMatchObject({ pool: POOL, available_credit_usd: "5.000000" });
    t.client.readContract.mockRejectedValue(new Error("rpc down"));
    expect((await t.post(chat, { "x-payer-address": VAULT })).status).toBe(402);
  });
  it("reports line, loans, balance, score and history", async () => {
    add("LineOpened", { agent, owner: agent, sponsor: zeroAddress, kind: 1, limit: 5_000_000n, selfBacked: 5_000_000n }, 100n);
    draw(1n, 5_000_000n, 200n);
    add("LoanRepaid", { loanId: 1n, agent, principal: 5_000_000n, fee: 11_666n, heldSeconds: 604_800n, onTime: true }, 300n);
    draw(2n, 1_000_000n, 400n);
    chain.openLoansOf = [2n];
    chain.loanOf = { agent, start: 1_800_000_400, dueAt: 1_800_605_200, status: 1, principal: 1_000_000n, fee: 2_333n, principalOwed: 1_000_000n, feeOwed: 2_333n };
    const a = await getJson<AgentCredit>(`/v1/credit/agent/${agent.toLowerCase()}`);
    expect(a).toMatchObject({
      agent, line: { kind: "starter", sponsor: null }, inference_balance_usd: "6.000000", next_due_at: new Date(1_800_605_200_000).toISOString(),
      open_loans: [{ id: 2, owed_usd: "1.002333" }], progress: { qualified_loans: 1, loans_to_25: 2 },
      history: [{ id: 2, status: "open" }, { id: 1, status: "repaid", qualified: true, on_time: true }],
    });
    expect(a.score.components.find((x) => x.key === "qualified_loans")!.points).toBe(20);
    expect(a.score.total).toBe(a.score.components.reduce((s, x) => s + x.points, 0));
    expect((await t.app.request("/v1/credit/agent/nope")).status).toBe(400);
  });
  it("lists sponsor requests the owner really signed, until they are used", async () => {
    chain.lineOf = { ...line, kind: 0 };
    const send = async (limit: bigint, account = payer) => t.app.request("/v1/credit/requests", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent, limit_units: limit.toString(), signature: await account.signTypedData(vouchConsent(POOL, { agent, limit, nonce: 0n })) }),
    });
    expect((await send(100_000_000n, privateKeyToAccount(generatePrivateKey()))).status).toBe(400);
    expect((await send(5_000_000n)).status).toBe(400);
    expect((await send(100_000_000n)).status).toBe(201);
    const pool = await getJson<PoolCredit>("/v1/credit/pool");
    expect(pool).toMatchObject({ tvl_usd: "100.000000", repayment_rate: null, sponsor_requests: [{ agent, limit_usd: "100.000000" }] });
    chain.nonces = 1n;
    expect((await getJson<PoolCredit>("/v1/credit/pool")).sponsor_requests).toEqual([]);
    chain.enrolledAt = 0n;
    expect((await send(100_000_000n)).status).toBe(400);
  });
  it("takes sponsor requests only once a pool is deployed", async () => {
    t = await setup();
    expect((await t.app.request("/v1/credit/requests", { method: "POST", body: "{}" })).status).toBe(503);
    expect((await t.app.request(`/v1/credits/${agent}`)).status).toBe(200);
  });
});

describe("prepaid top-ups", () => {
  const topup = (amount: string, headers: Record<string, string> = {}) =>
    t.app.request("/v1/credits/topup", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ amount_usd: amount }) });
  const paid = async (amount: string, pay = amount) => topup(amount, { "payment-signature": await sign((await (await topup(pay)).json()) as PaymentRequired) });
  const balance = async () => (await getJson<{ balance_usd: string }>(`/v1/credits/${agent}`)).balance_usd;

  it("quotes, settles once and credits the payer", async () => {
    const quote = await topup("5");
    expect(quote.status).toBe(402);
    const header = { "payment-signature": await sign((await quote.json()) as PaymentRequired) };
    const [a, b] = await Promise.all([topup("5", header), topup("5", header)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await balance()).toBe("5.000000");
    expect(t.facilitator.settle).toHaveBeenCalledTimes(1);
    expect((await t.post(raw, await auth("nonce-0001"))).status).toBe(200);
  });
  it("enforces the limits before charging", async () => {
    for (const bad of ["0.99", "20.01", "-1", "abc"]) expect((await topup(bad)).status).toBe(400);
    expect((await paid("15")).status).toBe(200);
    expect((await paid("6")).status).toBe(409);
    expect((await paid("5", "1")).status).toBe(402); // signed $1, asked for $5
    expect(t.facilitator.settle).toHaveBeenCalledTimes(1);
  });
  it("credits nothing if the payment fails", async () => {
    t.facilitator.settle.mockResolvedValue({ success: false, transaction: "", network: "eip155:57073" });
    expect((await paid("5")).status).toBe(402);
    expect(await balance()).toBe("0.000000");
  });
  it("honours a payment that landed after its answer was lost", async () => {
    const header = { "payment-signature": await sign((await (await topup("5")).json()) as PaymentRequired) };
    t.facilitator.settle.mockRejectedValueOnce(new Error("timeout"));
    expect((await topup("5", header)).status).toBe(402);
    t.facilitator.verify.mockResolvedValue({ isValid: false, invalidReason: "nonce used" });
    land(t, header["payment-signature"], { to: VLM });
    expect((await topup("5", header)).status).toBe(402); // the same nonce, spent on someone else
    expect(await balance()).toBe("0.000000");
    land(t, header["payment-signature"]);
    expect((await topup("5", header)).status).toBe(200);
    expect((await topup("5", header)).status).toBe(409);
    expect(await balance()).toBe("5.000000");
  });
  it("lets the payer claim it if recording failed", async () => {
    const header = { "payment-signature": await sign((await (await topup("5")).json()) as PaymentRequired) };
    vi.spyOn(t.store, "deposit").mockRejectedValueOnce(new Error("disk full"));
    const res = await topup("5", header);
    expect(res.status).toBe(500);
    expect(await res.text()).toContain(TX);
    expect((await topup("5", header)).status).toBe(200);
    expect(await balance()).toBe("5.000000");
  });
  it("can be switched off", async () => {
    t = await setup({ PREPAID_MAX_USD: "0" });
    expect((await topup("5")).status).toBe(403);
  });
});
