import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { USDT0, type TydroPosition } from "@inkvellum/config";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { beforeEach, describe, expect, it, vi } from "vitest";
// The real gateway, with only the chain, facilitator and provider faked.
import { setup } from "../../../apps/gateway/test/helpers";
import { InkVellumClient, type ClientOptions } from "../src/client";
import type { CreditLine } from "../src/credit";
import { clientFromEnv, defaultLedgerPath } from "../src/env";
import { Guardrails } from "../src/guardrails";
import { NotSentError } from "../src/onchain";
import { createServer } from "../src/server";
import type { TydroLine } from "../src/tydro";

let t: Awaited<ReturnType<typeof setup>>;
let file: string;
let clock: number;
beforeEach(async () => {
  t = await setup();
  file = join(mkdtempSync(join(tmpdir(), "inkvellum-")), "ledger.json");
  clock = Date.now();
});
const rails = (perCall = 1_000_000n, perDay = 5_000_000n) => new Guardrails({ maxPerCall: perCall, maxPerDay: perDay }, file, () => clock);
const make = (guardrails = rails(), extra: Partial<ClientOptions> = {}) =>
  new InkVellumClient({ gatewayUrl: "http://gw", privateKey: generatePrivateKey(), guardrails, fetcher: (async (url: string, init?: RequestInit) => t.app.request(url, init)) as typeof fetch, ...extra });
const ask = (content = "hello") => ({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content }], max_tokens: 50 });

describe("against the real gateway", () => {
  it.each([["USDC", undefined], ["USD₮0", USDT0]])("quotes, signs, pays and checks the receipt in %s", async (_n, asset) => {
    const guardrails = rails();
    const { response, receipt, receiptCheck } = await make(guardrails, { asset }).chat(ask());
    expect(response.choices).toHaveLength(1);
    expect(receiptCheck.valid).toBe(true);
    expect(guardrails.status().spent_last_24h_usd).toBe(receipt.pricing.charged_usdc);
  });
  it("estimates without paying, and needs a key to pay", async () => {
    const client = make(rails(), { privateKey: undefined });
    expect(await client.estimate(ask())).toMatchObject({ spread_bps: 800, within_call_limit: true });
    await expect(client.chat(ask())).rejects.toThrow(/AGENT_PRIVATE_KEY/);
    expect(t.facilitator.verify).not.toHaveBeenCalled();
  });
  it("uses a balance too small for the wallet minimum, and quotes that price", async () => {
    const client = make();
    expect((await client.estimate(ask())).max_cost_usd).toBe("0.002000");
    await t.store.deposit("d", client.address!, 1_000n, "topup"); // $0.001: under the $0.002 minimum, over the call's cost
    expect(Number((await client.estimate(ask())).max_cost_usd)).toBeLessThan(0.001);
    const { receipt } = await client.chat(ask());
    expect(receipt.settlement).toBe("credit");
    expect(Number(receipt.pricing.charged_usdc)).toBeLessThan(0.001);
    expect(t.facilitator.settle).not.toHaveBeenCalled();
  });
  it("returns a paid answer even if its receipt cannot be checked", async () => {
    const client = make(rails(), { fetcher: (async (url: string, init?: RequestInit) => { if (url.includes("well-known")) throw new TypeError("fetch failed"); return t.app.request(url, init); }) as typeof fetch });
    const { response, receiptCheck } = await client.chat(ask());
    expect(response.choices).toHaveLength(1);
    expect(receiptCheck).toEqual({ valid: false, reason: "Could not be checked: fetch failed" });
  });
  it("rejects a tampered receipt", async () => {
    const client = make();
    const { receipt } = await client.chat(ask());
    expect((await client.verify(receipt.receipt_id)).check.valid).toBe(true);
    expect((await client.verify(JSON.stringify({ ...receipt, model: "other" }))).check.valid).toBe(false);
  });
});

describe("guardrails", () => {
  it("refuses a quote over the per-call cap without signing", async () => {
    await expect(make(rails(1n)).chat(ask())).rejects.toThrow(/MAX_USD_PER_CALL/);
    expect(t.facilitator.verify).not.toHaveBeenCalled();
  });
  it("holds the daily cap across restarts, then rolls off", async () => {
    const cost = BigInt(Math.round(Number((await make().estimate(ask())).max_cost_usd) * 1e6));
    await make(rails(1_000_000n, cost)).chat(ask());
    await expect(make(rails(1_000_000n, cost)).chat(ask("next"))).rejects.toThrow(/MAX_USD_PER_DAY/);
    clock += 86_400_001;
    await make(rails(1_000_000n, cost)).chat(ask("next"));
  });
  it("refuses the 9th identical call in 10 minutes only", async () => {
    const client = make();
    for (let i = 0; i < 8; i++) await client.chat(ask());
    await expect(client.chat(ask())).rejects.toThrow(/Loop-breaker/);
    await client.chat(ask("different"));
    clock += 600_001;
    await client.chat(ask());
  });
  it("keeps a failed call booked until its signature expires", async () => {
    t.upstream.mockImplementation(async () => new Response("{}", { status: 500 }));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const guardrails = rails();
    await expect(make(guardrails).chat(ask())).rejects.toThrow(/502/);
    expect(Number(guardrails.status().spent_last_24h_usd)).toBeGreaterThan(0);
    clock += 700_000;
    expect(Number(guardrails.status().spent_last_24h_usd)).toBe(0);
  });
  it("counts a payment all day if the reply was lost", async () => {
    const guardrails = rails();
    const lossy = (async (url: string, init?: RequestInit) => {
      const res = await t.app.request(url, init);
      if (res.ok) throw new Error("socket hang up");
      return res;
    }) as typeof fetch;
    await expect(make(guardrails, { fetcher: lossy }).chat(ask())).rejects.toThrow("socket hang up");
    expect(t.facilitator.settle).toHaveBeenCalledTimes(1);
    clock += 700_000;
    expect(guardrails.status().spent_last_24h_usd).toBe("0.002000");
  });
  it("counts it all day if the gateway cannot tell whether it settled", async () => {
    t.facilitator.settle.mockRejectedValue(new Error("timeout"));
    const guardrails = rails();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(make(guardrails).chat(ask())).rejects.toThrow(/could not be confirmed/);
    clock += 700_000;
    expect(guardrails.status().spent_last_24h_usd).toBe("0.002000");
  });
  it("fails closed on a corrupt ledger or a mistyped limit", async () => {
    writeFileSync(file, "{oops");
    await expect(make().chat(ask())).rejects.toThrow(/unreadable/);
    expect(() => clientFromEnv({ MAX_USD_PER_DAY: "five" })).toThrow(/MAX_USD_PER_DAY/);
  });
});

describe("prepaid balance", () => {
  it("tops up once, then spends the balance at metered cost", async () => {
    const guardrails = rails();
    const client = make(guardrails);
    expect(await client.topUp(2_000_000n)).toMatchObject({ credited_usd: "2.000000", balance_usd: "2.000000" });
    const { receipt } = await client.chat(ask());
    expect(receipt).toMatchObject({ settlement: "credit", tx_hash: null });
    expect(t.facilitator.settle).toHaveBeenCalledTimes(1);
    expect(guardrails.status()).toMatchObject({ spent_last_24h_usd: "2.000000", spent_from_balance_last_24h_usd: receipt.pricing.charged_usdc });
  });
  it("holds top-ups to the daily limit", async () => {
    await expect(make(rails(1_000_000n, 1_500_000n)).topUp(2_000_000n)).rejects.toThrow(/MAX_USD_PER_DAY/);
    expect(t.facilitator.verify).not.toHaveBeenCalled();
  });
});

describe("auto-borrow", () => {
  const key = generatePrivateKey();
  const me = privateKeyToAccount(key).address;
  /** A credit line whose draws reach the real gateway's balance after `lag` failed attempts. */
  function fakeLine(over: { wallet?: bigint; available?: bigint; outstanding?: bigint } = {}) {
    let outstanding = over.outstanding ?? 0n;
    const line = {
      walletBalance: vi.fn(async () => over.wallet ?? 0n),
      position: vi.fn(async () => ({ available: over.available ?? 25_000_000n, outstanding })),
      borrow: vi.fn(async (amount: bigint) => {
        outstanding += amount;
        setTimeout(() => void t.store.deposit(`draw-${outstanding}`, me, amount, "loan"), 60);
        return { loanId: 1, tx: "0x01" as const, dueAt: "" };
      }),
      repay: vi.fn(), upgrade: vi.fn(),
    };
    return line satisfies CreditLine;
  }
  const borrower = (credit: ReturnType<typeof fakeLine>, guardrails = rails(), extra: Partial<ClientOptions> = {}) =>
    make(guardrails, { privateKey: key, credit, autoBorrow: { chunk: 5_000_000n, termDays: 7 }, retryMs: 20, ...extra });

  it("draws once when the wallet is empty, waits for the gateway, and answers", async () => {
    const line = fakeLine();
    const client = borrower(line);
    const { receipt } = await client.chat(ask());
    expect(receipt.settlement).toBe("credit");
    await client.chat(ask("again"));
    expect(line.borrow).toHaveBeenCalledTimes(1);
    expect(line.borrow).toHaveBeenCalledWith(5_000_000n, 7);
  });
  it("shares one draw between calls made side by side", async () => {
    const line = fakeLine();
    const client = borrower(line);
    await Promise.all([client.chat(ask("a")), client.chat(ask("b")), client.chat(ask("c"))]);
    expect(line.borrow).toHaveBeenCalledTimes(1);
  });
  it("uses the wallet while it can pay, and never borrows unless switched on", async () => {
    const rich = fakeLine({ wallet: 1_000_000n });
    expect((await borrower(rich).chat(ask())).receipt.settlement).toBe("x402");
    const off = fakeLine();
    await borrower(off, rails(), { autoBorrow: undefined }).chat(ask());
    expect(rich.borrow).not.toHaveBeenCalled();
    expect(off.borrow).not.toHaveBeenCalled();
  });
  it.each([
    ["the line has too little left", { available: 4_000_000n }, () => rails(), /less than the/],
    ["it would pass MAX_BORROW_USD", { outstanding: 1n }, () => rails(), /MAX_BORROW_USD/],
    ["it would pass MAX_USD_PER_DAY", {}, () => rails(1_000_000n, 4_000_000n), /MAX_USD_PER_DAY/],
    ["the call itself is over MAX_USD_PER_CALL", {}, () => rails(1n), /MAX_USD_PER_CALL/],
  ])("refuses when %s", async (_n, state, guardrails, message) => {
    const line = fakeLine(state);
    await expect(borrower(line, guardrails()).chat(ask())).rejects.toThrow(message);
    expect(line.borrow).not.toHaveBeenCalled();
  });
  it("never borrows inside a runaway loop", async () => {
    const line = fakeLine();
    const guardrails = rails();
    for (let i = 0; i < 8; i++) guardrails.checkLoop(ask());
    await expect(borrower(line, guardrails).chat(ask())).rejects.toThrow(/Loop-breaker/);
    expect(line.borrow).not.toHaveBeenCalled();
  });
  it("must be switched on explicitly, with what it needs", () => {
    expect(() => clientFromEnv({ INKVELLUM_AUTO_BORROW: "yes" })).toThrow(/true or false/);
    expect(() => clientFromEnv({ INKVELLUM_AUTO_BORROW: "true" })).toThrow(/INKVELLUM_CREDIT_POOL_ADDRESS/);
  });
});

describe("Tydro rail", () => {
  const key = generatePrivateKey();
  const SPONSOR = "0x3333333333333333333333333333333333333333" as const;
  type State = Partial<{ wallet: bigint; allowance: bigint; health: number; collateral: bigint; debt: bigint; fails: Error }>;
  /** A sponsor with $1,000 of collateral. Draws land in the wallet at once, as real ones do once confirmed. */
  function fakeTydro(over: State = {}) {
    const s = { wallet: 0n, allowance: 25_000_000n, collateral: 1_000n, debt: 0n, ...over };
    return {
      delegator: SPONSOR,
      walletBalance: vi.fn(async () => s.wallet),
      position: vi.fn(async (): Promise<TydroPosition> => ({
        delegator: SPONSOR, agent: SPONSOR, allowance: s.allowance, collateral: s.collateral * 10n ** 8n, debt: s.debt * 10n ** 8n, availableBorrows: (s.collateral * 85n * 10n ** 6n) - s.debt * 10n ** 8n,
        liquidationThreshold: 8_800n, usdcDebt: s.debt * 1_000_000n + 25_000_000n - s.allowance, healthFactor: null, borrowApr: 0.063,
      })),
      borrow: vi.fn(async (amount: bigint) => { if (s.fails) throw s.fails; s.wallet += amount; s.allowance -= amount; return { tx: "0x01" as const }; }),
      repay: vi.fn(async (amount: bigint) => { s.wallet -= amount; return { tx: "0x02" as const, paid: amount }; }),
    } satisfies TydroLine;
  }
  const borrower = (tydro: ReturnType<typeof fakeTydro>, guardrails = rails(), extra: Partial<ClientOptions> = {}) =>
    make(guardrails, { privateKey: key, tydro, autoBorrow: { chunk: 5_000_000n, termDays: 7 }, ...extra });

  it("draws real USDC once and pays the call from the wallet", async () => {
    const line = fakeTydro();
    const guardrails = rails();
    const client = borrower(line, guardrails);
    const answers = await Promise.all([client.chat(ask("a")), client.chat(ask("b"))]);
    expect(answers.map((a) => a.receipt.settlement)).toEqual(["x402", "x402"]);
    expect(line.borrow).toHaveBeenCalledTimes(1);
    expect(line.borrow).toHaveBeenCalledWith(5_000_000n);
    expect(guardrails.tydroDebt(SPONSOR)).toBe(5_000_000n);
  });
  it("draws more than the usual chunk when one call needs it", async () => {
    const line = fakeTydro();
    const big = { ...ask(), model: "claude-opus-5.6", max_tokens: 128_000 };
    const guardrails = rails(10_000_000n, 10_000_000n);
    const { receipt } = await borrower(line, guardrails, { autoBorrow: { chunk: 1_000_000n, termDays: 7 } }).chat(big);
    const [drawn] = line.borrow.mock.calls[0]!;
    expect(Number(drawn) / 1e6).toBeGreaterThanOrEqual(Number(receipt.pricing.charged_usdc));
    expect(Number(drawn) / 1e6 - Number(receipt.pricing.charged_usdc)).toBeLessThan(0.01);
  });
  it.each<[string, State, () => Guardrails, RegExp]>([
    ["the allowance is too small", { allowance: 4_999_999n }, () => rails(), /allowance/],
    ["the collateral cannot support it", { collateral: 5n }, () => rails(), /collateral/],
    ["the sponsor would end up under 1.5", { collateral: 100n, debt: 55n }, () => rails(), /health factor at 1\.47/],
    ["it would pass MAX_USD_PER_DAY", {}, () => rails(1_000_000n, 1_000n), /MAX_USD_PER_DAY/],
    ["the call is over MAX_USD_PER_CALL", {}, () => rails(1n), /MAX_USD_PER_CALL/],
  ])("refuses when %s", async (_n, state, guardrails, message) => {
    const line = fakeTydro(state);
    await expect(borrower(line, guardrails()).chat(ask())).rejects.toThrow(message);
    expect(line.borrow).not.toHaveBeenCalled();
  });
  it("never borrows inside a runaway loop, or unless switched on", async () => {
    const line = fakeTydro();
    const guardrails = rails();
    for (let i = 0; i < 8; i++) guardrails.checkLoop(ask());
    await expect(borrower(line, guardrails).chat(ask())).rejects.toThrow(/Loop-breaker/);
    await borrower(line, rails(), { autoBorrow: undefined }).chat(ask("other"));
    expect(line.borrow).not.toHaveBeenCalled();
  });
  it("shares the daily limit between borrowing and spending, and draws less when little is left", async () => {
    const line = fakeTydro();
    const guardrails = rails();
    guardrails.book("earlier", 3_000_000n, "wallet", "x");
    const client = borrower(line, guardrails);
    await expect(client.borrow(2_000_001n)).rejects.toThrow(/MAX_USD_PER_DAY/);
    await client.chat(ask());
    expect(line.borrow).toHaveBeenCalledWith(2_000_000n);
  });
  it("remembers the debt across restarts, and lowers it as it is repaid", async () => {
    const line = fakeTydro();
    await borrower(line, rails(1_000_000n, 50_000_000n)).borrow(4_000_000n);
    const client = borrower(line, rails(1_000_000n, 50_000_000n));
    await expect(client.borrow(2_000_000n)).rejects.toThrow(/MAX_BORROW_USD/);
    expect(await client.repay({ amount: 3_000_000n })).toMatchObject({ rail: "tydro", paid_usd: "3.000000", principal_left_usd: "1.000000" });
    expect(await client.repay()).toMatchObject({ paid_usd: "1.000000", principal_left_usd: "0.000000" });
    await expect(client.repay()).rejects.toThrow(/No unpaid Tydro borrowing/);
  });
  it("limits repaying to the day's spending beyond what this agent borrowed", async () => {
    const line = fakeTydro({ debt: 500n, wallet: 900_000_000n, collateral: 10_000n });
    const guardrails = rails();
    const client = borrower(line, guardrails);
    await expect(client.repay({ amount: 500_000_000n })).rejects.toThrow(/MAX_USD_PER_DAY/);
    expect(line.repay).not.toHaveBeenCalled();
    await client.borrow(5_000_000n);
    guardrails.book("spent", 4_000_000n, "wallet", "x");
    // Together these are $1 over the debt, so the second one counts $1 and a third is refused.
    await Promise.all([client.repay({ amount: 3_000_000n }), client.repay({ amount: 3_000_000n })]);
    expect(guardrails.status().spent_last_24h_usd).toBe("5.000000");
    await expect(client.repay({ amount: 1n })).rejects.toThrow(/MAX_USD_PER_DAY/);
  });
  it("does not count a repayment that was never sent", async () => {
    const line = fakeTydro({ debt: 500n });
    const guardrails = rails();
    line.repay.mockRejectedValueOnce(new NotSentError("no gas")).mockRejectedValueOnce(new Error("timed out"));
    const client = borrower(line, guardrails);
    await expect(client.repay({ amount: 2_000_000n })).rejects.toThrow("no gas");
    expect(guardrails.status().spent_last_24h_usd).toBe("0.000000");
    await expect(client.repay({ amount: 2_000_000n })).rejects.toThrow("timed out");
    expect(guardrails.status().spent_last_24h_usd).toBe("2.000000");
  });
  it("forgets a draw that was never sent, but keeps one whose fate is unclear", async () => {
    const guardrails = rails();
    await expect(borrower(fakeTydro({ fails: new NotSentError("no gas") }), guardrails).borrow(5_000_000n)).rejects.toThrow("no gas");
    expect([guardrails.tydroDebt(SPONSOR), guardrails.borrowLeft()]).toEqual([0n, 5_000_000n]);
    await expect(borrower(fakeTydro({ fails: new Error("timed out") }), guardrails).borrow(5_000_000n)).rejects.toThrow("timed out");
    expect([guardrails.tydroDebt(SPONSOR), guardrails.borrowLeft()]).toEqual([5_000_000n, 0n]);
  });
  it("on auto, falls back to the inkVellum pool only when Tydro sent nothing", async () => {
    const pool = () => ({ walletBalance: vi.fn(async () => 0n), position: vi.fn(async () => ({ available: 25_000_000n, outstanding: 0n })), borrow: vi.fn(async () => ({ loanId: 1, tx: "0x03" as const, dueAt: "" })), repay: vi.fn(), upgrade: vi.fn() });
    const credit = pool();
    expect(await borrower(fakeTydro({ allowance: 0n }), rails(), { credit, rail: "auto" }).borrow(5_000_000n)).toMatchObject({ rail: "inkvellum-pool" });
    const unused = pool();
    file += "2";
    await expect(borrower(fakeTydro({ fails: new Error("timed out") }), rails(), { credit: unused, rail: "auto" }).borrow(5_000_000n)).rejects.toThrow("timed out");
    expect(unused.borrow).not.toHaveBeenCalled();
  });
  it("picks the rail from its settings, and refuses ones that cannot work", () => {
    const base = { AGENT_PRIVATE_KEY: key, TYDRO_DELEGATOR_ADDRESS: SPONSOR };
    expect(() => clientFromEnv({ ...base, INKVELLUM_AUTO_BORROW: "true" })).not.toThrow();
    expect(() => clientFromEnv({ ...base, TYDRO_DELEGATOR_ADDRESS: privateKeyToAccount(key).address })).toThrow(/sponsor's wallet/);
    expect(() => clientFromEnv({ ...base, CREDIT_RAIL: "aave" })).toThrow(/CREDIT_RAIL/);
    expect(() => clientFromEnv({ CREDIT_RAIL: "tydro" })).toThrow(/TYDRO_DELEGATOR_ADDRESS/);
    expect(() => clientFromEnv({ ...base, CREDIT_RAIL: "inkvellum-pool" })).toThrow(/INKVELLUM_CREDIT_POOL_ADDRESS/);
    expect(() => clientFromEnv({ ...base, INKVELLUM_AUTO_BORROW: "true", INKVELLUM_PAY_WITH: "USDT0" })).toThrow(/INKVELLUM_PAY_WITH=USDC/);
  });
});

it("serves its tools over MCP", async () => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([createServer(make(), "0.0.0").connect(a), client.connect(b)]);
  expect((await client.listTools()).tools.map((x) => x.name).sort()).toEqual([
    "borrow_for_inference", "chat_completion", "check_credit_line", "check_spend_limits", "estimate_cost", "get_credit_score", "list_models", "repay_loan", "top_up_credits", "upgrade_credit_line", "verify_receipt",
  ]);
  const text = async (name: string, args: object = {}) => ((await client.callTool({ name, arguments: { ...args } })).content as { text: string }[])[0]!.text;
  expect(JSON.parse(await text("list_models")).length).toBeGreaterThan(5);
  expect(JSON.parse(await text("chat_completion", ask()))).toMatchObject({ message: { content: "hi" }, receipt_valid: true });
  expect(JSON.parse(await text("chat_completion", ask()))).not.toHaveProperty("answer_problem");
  const stopped = (message: object) => async () => Response.json({ choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: "length" }], usage: { prompt_tokens: 9, completion_tokens: 50 } });
  t.upstream.mockImplementation(stopped({ content: null, reasoning: "Let me think" }));
  expect(JSON.parse(await text("chat_completion", { ...ask("empty"), reasoning_effort: "low" }))).toMatchObject({ answer_problem: expect.stringMatching(/no answer.*Raise max_tokens/) });
  expect(JSON.parse(t.upstream.mock.lastCall![1]!.body as string)).toMatchObject({ reasoning_effort: "low", max_tokens: 50 });
  t.upstream.mockImplementation(stopped({ content: "Ink is a" }));
  expect(JSON.parse(await text("chat_completion", ask("cut")))).toMatchObject({ answer_problem: expect.stringMatching(/cut off/) });
  expect(JSON.parse(await text("check_spend_limits"))).toHaveProperty("remaining_usd");
  expect(await text("borrow_for_inference", { amount_usd: "5", term_days: 7 })).toMatch(/TYDRO_DELEGATOR_ADDRESS/);
  expect(JSON.parse(await text("check_credit_line"))).toMatchObject({ inkvellum_pool: expect.stringMatching(/Not live yet/), score: 4 });
  await client.close();
});

describe("settings from before the rename", () => {
  it("still reads VELLUM_ names, and prefers the new ones", () => {
    expect(() => clientFromEnv({ VELLUM_RECEIPT_SIGNER: "nonsense" })).toThrow(/RECEIPT_SIGNER must be an address/);
    expect(() => clientFromEnv({ VELLUM_PAY_WITH: "DAI" })).toThrow(/PAY_WITH/);
    expect(() => clientFromEnv({ VELLUM_PAY_WITH: "DAI", INKVELLUM_PAY_WITH: "" })).toThrow(/PAY_WITH/);
    expect(() => clientFromEnv({ VELLUM_PAY_WITH: "DAI", INKVELLUM_PAY_WITH: "USDC" })).not.toThrow();
  });
  it("keeps an existing spending record", () => {
    const home = mkdtempSync(join(tmpdir(), "inkvellum-"));
    const [current, old] = [".inkvellum", ".vellum-ink"].map((dir) => join(home, dir, "ledger.json")) as [string, string];
    expect(defaultLedgerPath(home)).toBe(current);
    mkdirSync(join(home, ".vellum-ink")); writeFileSync(old, "{}");
    expect(defaultLedgerPath(home)).toBe(old);
    mkdirSync(join(home, ".inkvellum")); writeFileSync(current, "{}");
    expect(defaultLedgerPath(home)).toBe(current);
  });
});
