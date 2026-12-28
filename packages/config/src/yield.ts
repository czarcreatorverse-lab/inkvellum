import type { ModelPricing } from "./models";
import { chargeAtomic, wholesalePico } from "./pricing";

export const PROTOCOL_FEE_BPS = 1_000;
/** The "typical call" behind every calls-per-day figure. */
export const TYPICAL_CALL = { prompt: 1_000, completion: 500 } as const;

/** Aave quotes its supply rate as an annual rate in ray (1e27). */
export const rayToApr = (ray: bigint) => Number(ray) / 1e27;

/** Yield is harvested to credits, not compounded, so the daily figure uses the simple rate. */
export function dailyCreditUsd(depositUsd: number, apr: number, feeBps = PROTOCOL_FEE_BPS): number {
  return ((depositUsd * apr) / 365) * (1 - feeBps / 10_000);
}

export function callCostUsd(pricing: ModelPricing, spreadBps: number): number {
  return Number(chargeAtomic(wholesalePico(pricing, TYPICAL_CALL.prompt, TYPICAL_CALL.completion), spreadBps)) / 1e6;
}
