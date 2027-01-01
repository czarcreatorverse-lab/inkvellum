import type { ModelPricing, Rates } from "./models";

export const DEFAULT_SPREAD_BPS = 800;
export const HOLDER_SPREAD_BPS = 0;
/** Least a wallet-paid call costs, because each one also costs the gateway a settlement transaction. */
export const DEFAULT_MIN_CHARGE_USD = "0.002";

const PICO_PER_ATOMIC = 1_000_000n; // 1e-6 USD (one stablecoin unit) = 1e6 pico-USD

export function ratesFor(pricing: ModelPricing, promptTokens: number): Rates {
  const long = pricing.longContext;
  return long && promptTokens >= long.minPromptTokens ? long : pricing;
}

/** Exact cost in pico-USD (1e-12): tokens × (USD per 1M tokens, in 1e-6 USD). Integer maths only. */
export function wholesalePico(pricing: ModelPricing, promptTokens: number, completionTokens: number): bigint {
  const r = ratesFor(pricing, promptTokens);
  const perMillion = (usd: number) => BigInt(Math.round(usd * 1e6));
  return BigInt(promptTokens) * perMillion(r.input) + BigInt(completionTokens) * perMillion(r.output);
}

/** Adds the spread and rounds up to a whole stablecoin unit (never below one). */
export function chargeAtomic(pico: bigint, spreadBps: number): bigint {
  const numerator = pico * BigInt(10_000 + spreadBps);
  const denominator = 10_000n * PICO_PER_ATOMIC;
  const units = (numerator + denominator - 1n) / denominator;
  return units > 0n ? units : 1n;
}

function fixed(value: bigint, decimals: number, minDecimals: number): string {
  const s = value.toString().padStart(decimals + 1, "0");
  const frac = s.slice(-decimals).replace(/0+$/, "").padEnd(minDecimals, "0");
  return `${s.slice(0, -decimals)}.${frac}`;
}
export const formatPicoUsd = (pico: bigint) => fixed(pico, 12, 6);
export const formatAtomic = (units: bigint) => fixed(units, 6, 6);

/**
 * Letters per token. Random letters, which have long runs without or with only vowels, and runs too long to be a word take
 * about two. Long words take more tokens each, above all outside English.
 */
const lettersPerToken = (run: string) => (run.length > 20 || /[^aeiouy]{4}|[aeiouy]{4}/i.test(run) ? 2 : run.length > 8 ? 3 : 5);

/**
 * Token estimate for quoting, without a per-vendor tokenizer. Linear time, and it
 * deliberately leans high on dense text (hashes, base64, CJK) so quotes cover real usage. Every character
 * must match something here: one that counts for nothing is one that callers can send for free.
 */
export function estimateTokens(text: string): number {
  let tokens = 0;
  for (const m of text.matchAll(/[A-Z]?[a-z]+|[A-Z]+| ?[0-9]+|[ \t]+|[\r\n]+|[\x21-\x7e]|[^\x00-\x7f]|[\x00-\x1f\x7f]/gu)) {
    const run = m[0];
    const c = run.codePointAt(0)!;
    if (c > 0x7f) tokens += c < 0x800 ? 1 : c < 0x10000 ? 1.5 : 3;
    else if (c === 32 && /\d$/.test(run)) tokens += 1 + Math.ceil((run.length - 1) / 2); // the space is a token of its own here
    else if (c === 32 || c === 9) tokens += run.length === 1 ? 0 : run.length / 4;
    else if (c < 32) tokens += Math.ceil(run.length / 2);
    else if (c >= 48 && c <= 57) tokens += Math.ceil(run.length / 2);
    else if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) tokens += Math.ceil(run.length / lettersPerToken(run));
    else tokens += 1;
  }
  return Math.ceil(tokens * 1.1);
}
