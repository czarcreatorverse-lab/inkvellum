import type { AgentCredit, PoolCredit } from "@vellum-ink/config";
import { askGateway } from "./site";

async function get<T>(path: string): Promise<T> {
  const res = await askGateway(path);
  const body = (await res.json().catch(() => null)) as (T & { error?: { message: string } }) | null;
  if (!res.ok || !body) throw new Error(body?.error?.message ?? `The gateway returned an error (${res.status}).`);
  return body;
}
export const getAgentCredit = (address: string) => get<AgentCredit>(`/v1/credit/agent/${address}`);
export const getPoolCredit = () => get<PoolCredit>("/v1/credit/pool");

export async function postSponsorRequest(body: { agent: string; limit_units: string; signature: string }): Promise<void> {
  const res = await askGateway("/v1/credit/requests", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: { message: string } } | null)?.error?.message ?? "The request was not listed");
}

/** In UTC, so the server and every reader see the same date. */
export const day = (iso: string | number) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
