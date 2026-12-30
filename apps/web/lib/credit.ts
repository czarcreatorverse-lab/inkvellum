import type { AgentCreditReply, PoolCreditReply } from "@inkvellum/config";
import { askGateway } from "./site";

async function get<T>(path: string): Promise<T> {
  const res = await askGateway(path);
  const body = (await res.json().catch(() => null)) as (T & { error?: { message: string } }) | null;
  if (!res.ok || !body) throw new Error(body?.error?.message ?? `The gateway returned an error (${res.status}).`);
  return body;
}
export const getAgentCredit = (address: string) => get<AgentCreditReply>(`/v1/credit/agent/${address}`);
/** The same, for the parts of the page that need the inkVellum pool to be live. */
export async function getPoolLine(address: string) {
  const reply = await getAgentCredit(address);
  if (reply.mode !== "inkvellum-pool") throw new Error("The gateway has no inkVellum pool yet.");
  return reply;
}
export async function getPoolCredit() {
  const reply = await get<PoolCreditReply>("/v1/credit/pool");
  if (reply.mode !== "inkvellum-pool") throw new Error("The gateway has no inkVellum pool yet.");
  return reply;
}

export async function postSponsorRequest(body: { agent: string; limit_units: string; signature: string }): Promise<void> {
  const res = await askGateway("/v1/credit/requests", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: { message: string } } | null)?.error?.message ?? "The request was not listed");
}

/** In UTC, so the server and every reader see the same date. */
export const day = (iso: string | number) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
