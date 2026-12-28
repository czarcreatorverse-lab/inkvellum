import type { InferenceReceipt } from "@vellum-ink/config";

/** A genuine receipt, from the live gateway's first paid call on 28 December 2026. */
export const SAMPLE_RECEIPT: InferenceReceipt = {
  version: 1,
  receipt_id: "299e8327-ac45-4f47-be0c-3e2d1b96f2e4",
  network: "eip155:57073",
  tx_hash: "0xb6e6a2068bb5e3c9a15d6f8d498986afba6d34a472da01017aaacaabfb2f1d26",
  settlement: "x402",
  asset: "0x2D270e6886d130D724215A266106e6832161EAEd",
  payer: "0x694a39DfF324B12B6547ff7575a0f16bd78A0793",
  model: "deepseek-v4.1-flash",
  tier: "fast",
  tokens: { prompt: 40, completion: 32, total: 72 },
  usage_source: "upstream",
  pricing: { wholesale_usd: "0.00000968", spread_bps: 800, metered_usdc: "0.000011", charged_usdc: "0.002000" },
  failover_attempts: 0,
  timestamp_utc: "2026-12-28T04:55:25.723Z",
  signer: "0xE17E2094C9AB1A76b50e1D8aEd9aBD00e419D0b7",
  signature: "0xe59c529b06423177e805f601ccc1d51c594c0842f8279df503bfe16c76d9d1b708377e4fa9c1b24e556316d3cd3a2fd47ea9f7a597ab88bc37ff4fa8f714a0cc1b",
};
