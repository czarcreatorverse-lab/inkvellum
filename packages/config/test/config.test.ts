import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { SAMPLE_RECEIPT } from "../../../apps/web/lib/sample";
import {
  canonicalJson, chargeAtomic, estimateTokens, formatPicoUsd, receiptMessage, verifyReceipt, wholesalePico,
  type InferenceReceipt, type ReceiptBody,
} from "../src";

describe("pricing", () => {
  const p = { input: 2, output: 10, longContext: { minPromptTokens: 100, input: 4, output: 15 } };
  it("is exact and applies long-context rates", () => {
    expect(wholesalePico(p, 10, 1)).toBe(30_000_000n);
    expect(wholesalePico(p, 100, 1)).toBe(415_000_000n);
    expect(formatPicoUsd(30_000_000n)).toBe("0.000030");
  });
  it("rounds charges up, with a one-unit floor", () => {
    expect(chargeAtomic(30_000_000n, 0)).toBe(30n);
    expect(chargeAtomic(30_000_000n, 800)).toBe(33n);
    expect(chargeAtomic(1n, 0)).toBe(1n);
  });
});

describe("estimateTokens", () => {
  it("covers plain and dense text", () => {
    expect(estimateTokens("The quick brown fox jumps over the lazy dog.")).toBeGreaterThanOrEqual(10);
    expect(estimateTokens("9f86d081884c7d659a2feaa0c55ad015")).toBeGreaterThanOrEqual(18);
    expect(estimateTokens("你好世界")).toBeGreaterThanOrEqual(4);
  });
  it("lets no character through for free", () => {
    for (let c = 0; c < 0x3000; c++) {
      if (c === 32) continue; // a single space belongs to the word after it
      const text = String.fromCharCode(c).repeat(100);
      if (estimateTokens(text) < 20) throw new Error(`U+${c.toString(16)} counts for ${estimateTokens(text)}`);
    }
    expect(estimateTokens("1 ".repeat(100))).toBeGreaterThanOrEqual(199);
    expect(estimateTokens("xqzjvkwpbt".repeat(20))).toBeGreaterThanOrEqual(100);
  });
  it("covers long words in other languages, and invented ones", () => { // real counts from OpenAI's o200k tokenizer
    expect(estimateTokens("Kaikki ihmiset syntyvat vapaina ja tasavertaisina arvoltaan ja oikeuksiltaan. Heille on annettu jarki ja omatunto.")).toBeGreaterThanOrEqual(36);
    expect(estimateTokens("Watu wote wamezaliwa huru, hadhi na haki zao ni sawa. Wote wamejaliwa akili na dhamiri, hivyo yapasa watendeane kindugu.")).toBeGreaterThanOrEqual(36);
    expect(estimateTokens("aeiou".repeat(800))).toBeGreaterThanOrEqual(2_000);
    expect(estimateTokens("bakodu".repeat(600))).toBeGreaterThanOrEqual(1_800);
  });
  it("is linear on hostile input", () => {
    const start = Date.now();
    estimateTokens("a".repeat(2_000_000) + "🙂".repeat(100_000));
    expect(Date.now() - start).toBeLessThan(2_000);
  });
});

describe("receipts", async () => {
  const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
  const body: ReceiptBody = {
    version: 1, receipt_id: "r1", network: "eip155:57073", tx_hash: `0x${"ab".repeat(32)}`, settlement: "x402",
    asset: account.address, payer: account.address, model: "m", tier: "fast",
    tokens: { prompt: 1, completion: 2, total: 3 }, usage_source: "upstream",
    pricing: { wholesale_usd: "0.1", spread_bps: 800, metered_usdc: "0.1", charged_usdc: "0.1" },
    failover_attempts: 0, timestamp_utc: "2026-12-27T00:00:00.000Z", signer: account.address,
  };
  const receipt: InferenceReceipt = { ...body, signature: await account.signMessage({ message: receiptMessage(body) }) };
  it("does not depend on key order", () => expect(canonicalJson({ b: 1, a: [{ d: 1, c: null }] })).toBe('{"a":[{"c":null,"d":1}],"b":1}'));
  it("accepts the real thing", async () => expect((await verifyReceipt(receipt, account.address)).valid).toBe(true));
  it("signs under the new name, and still accepts a real receipt from before the rename", async () => {
    expect(receiptMessage(body)).toMatch(/^inkVellum receipt v1\n/);
    expect((await verifyReceipt(SAMPLE_RECEIPT, SAMPLE_RECEIPT.signer)).valid).toBe(true);
    expect((await verifyReceipt({ ...SAMPLE_RECEIPT, model: "x" }, SAMPLE_RECEIPT.signer)).valid).toBe(false);
  });
  it("rejects tampering, strangers and junk", async () => {
    expect((await verifyReceipt({ ...receipt, model: "x" }, account.address)).valid).toBe(false);
    expect((await verifyReceipt(receipt, "0x2D270e6886d130D724215A266106e6832161EAEd")).valid).toBe(false);
    expect((await verifyReceipt({ ...receipt, signature: "0x12" }, account.address)).valid).toBe(false);
  });
});
