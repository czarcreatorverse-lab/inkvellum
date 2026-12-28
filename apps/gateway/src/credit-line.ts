import {
  computeScore, CREDIT_RULES, creditPoolAbi, formatAtomic, LINE_KINDS, replay, vouchConsent, type AgentCredit, type CreditLoan, type OpenLoan, type PoolCredit,
} from "@vellum-ink/config";
import type { Hono } from "hono";
import { getAddress, isAddress, isAddressEqual, recoverTypedDataAddress, zeroAddress, type Address, type Hex } from "viem";
import { z } from "zod";
import type { InkClient } from "./chain";
import type { Env } from "./env";
import type { Indexer } from "./indexer";
import type { Store } from "./store";

const WINDOW_MS = 30 * 86_400_000;
const MAX_REQUESTS = 50;
const HINT_TTL_MS = 3_000;
const iso = (seconds: number | bigint) => new Date(Number(seconds) * 1000).toISOString();
const fail = (message: string) => ({ error: { message, type: "invalid_request_error" } });

export interface CreditHint { pool: Address; available_credit_usd: string; details: string }

export class CreditLines {
  private readonly hints = new Map<string, { value: bigint; expires: number }>();
  constructor(private readonly env: Env, private readonly client: InkClient, private readonly store: Store, private readonly indexer: Indexer) {}

  private get pool(): Address | undefined { return this.env.VELLUM_CREDIT_POOL_ADDRESS; }

  /** Added to a 402 when the caller has credit to draw. Never delays or breaks a quote for long: errors mean no hint. */
  async hint(agent: Address | undefined): Promise<CreditHint | undefined> {
    if (!this.pool || !agent) return undefined;
    const key = agent.toLowerCase();
    let hit = this.hints.get(key);
    if (!hit || hit.expires < Date.now()) {
      try {
        const value = await this.client.readContract({ address: this.pool, abi: creditPoolAbi, functionName: "availableCredit", args: [agent] });
        if (this.hints.size >= 10_000) this.hints.clear();
        this.hints.set(key, (hit = { value, expires: Date.now() + HINT_TTL_MS }));
      } catch { return undefined; }
    }
    if (hit.value === 0n) return undefined;
    return { pool: this.pool, available_credit_usd: formatAtomic(hit.value), details: `${this.env.GATEWAY_PUBLIC_URL}/v1/credit/agent/${agent}` };
  }

  async agent(agent: Address): Promise<AgentCredit> {
    const address = this.pool!;
    const call = { address, abi: creditPoolAbi } as const;
    await this.indexer.poolNow();
    const [owner, line, available, ids, qualified, large, enrolled, clean, events, usage, balance] = await Promise.all([
      this.client.readContract({ ...call, functionName: "ownerOf", args: [agent] }),
      this.client.readContract({ ...call, functionName: "lineOf", args: [agent] }),
      this.client.readContract({ ...call, functionName: "availableCredit", args: [agent] }),
      this.client.readContract({ ...call, functionName: "openLoansOf", args: [agent] }),
      this.client.readContract({ ...call, functionName: "qualifiedLoans", args: [agent] }),
      this.client.readContract({ ...call, functionName: "largeQualifiedLoans", args: [agent] }),
      this.client.readContract({ ...call, functionName: "enrolledAt", args: [agent] }),
      this.client.readContract({ ...call, functionName: "hasCleanRecord", args: [agent] }),
      this.store.poolEvents(),
      this.store.usage(agent, Date.now() - WINDOW_MS),
      this.store.creditBalance(agent),
    ]);
    const loans = await Promise.all(ids.map((id) => this.client.readContract({ ...call, functionName: "loanOf", args: [id] })));
    const open = loans.map((l, i): OpenLoan => ({
      id: Number(ids[i]), principal_usd: formatAtomic(l.principal), owed_usd: formatAtomic(l.principalOwed + l.feeOwed), borrowed_at: iso(l.start), due_at: iso(l.dueAt),
      qualifies_at: iso(l.start + CREDIT_RULES.qualifyingHold), default_after: iso(l.dueAt + CREDIT_RULES.grace),
    }));
    const history = [...replay(events).loans.values()].filter((l) => isAddressEqual(l.agent, agent)).sort((a, b) => b.id - a.id).map((l): CreditLoan => ({
      id: l.id, status: l.status, principal_usd: formatAtomic(l.principal), fee_usd: formatAtomic(l.fee), borrowed_at: iso(l.start), due_at: iso(l.dueAt),
      closed_at: l.closedAt === null ? null : iso(l.closedAt), on_time: l.onTime, qualified: l.qualified, draw_tx: l.drawTx, close_tx: l.closeTx,
    }));
    return {
      agent, owner, pool: address,
      line: line.kind === 0 ? null : {
        kind: LINE_KINDS[line.kind] ?? "none", limit_usd: formatAtomic(line.limit), outstanding_usd: formatAtomic(line.outstanding),
        sponsor: line.sponsor === zeroAddress ? null : line.sponsor, stopped: line.stopped, opened_at: iso(line.openedAt),
      },
      available_credit_usd: formatAtomic(available), open_loans: open, next_due_at: open.map((l) => l.due_at).sort()[0] ?? null, inference_balance_usd: formatAtomic(balance),
      progress: {
        qualified_loans: Number(qualified), large_qualified_loans: Number(large), loans_to_25: Math.max(0, CREDIT_RULES.qualifyingLoans - Number(qualified)),
        eligible_for_25_at: enrolled ? iso(Number(enrolled) + CREDIT_RULES.qualifyingAge) : null, clean_record: clean,
      },
      score: computeScore(agent, events, usage, Math.floor(Date.now() / 1000)), history,
    };
  }

  async summary(): Promise<PoolCredit> {
    const address = this.pool!;
    const call = { address, abi: creditPoolAbi } as const;
    await this.indexer.poolNow();
    const [tvl, idle, lent, reserve, events, rows] = await Promise.all([
      this.client.readContract({ ...call, functionName: "totalAssets" }), this.client.readContract({ ...call, functionName: "idleAssets" }),
      this.client.readContract({ ...call, functionName: "lent" }), this.client.readContract({ ...call, functionName: "reserveFree" }),
      this.store.poolEvents(), this.store.sponsorRequests(MAX_REQUESTS),
    ]);
    const loans = [...replay(events).loans.values()];
    const count = (status: string) => loans.filter((l) => l.status === status).length;
    const [repaid, defaulted] = [count("repaid"), count("defaulted")];
    // A request ends when its signature is used or cancelled, or the agent gets a line some other way.
    const live = await Promise.all(rows.map(async (r) => {
      const agent = r.agent as Address;
      const [nonce, line] = await Promise.all([
        this.client.readContract({ ...call, functionName: "nonces", args: [agent] }), this.client.readContract({ ...call, functionName: "lineOf", args: [agent] }),
      ]);
      if (nonce.toString() !== r.nonce) { await this.store.deleteSponsorRequest(r.agent); return null; }
      return line.kind === 0 ? r : null;
    }));
    return {
      pool: address, seat_vault: this.env.VELLUM_SEAT_VAULT_ADDRESS ?? null, tvl_usd: formatAtomic(tvl), idle_usd: formatAtomic(idle), lent_usd: formatAtomic(lent), reserve_free_usd: formatAtomic(reserve),
      active_loans: count("open"), loans_total: loans.length, loans_repaid: repaid, loans_defaulted: defaulted, repayment_rate: repaid + defaulted ? repaid / (repaid + defaulted) : null,
      sponsor_requests: live.filter((r) => r !== null).map((r) => ({
        agent: r.agent as Address, owner: r.owner as Address, limit_usd: formatAtomic(BigInt(r.limitUnits)), nonce: r.nonce, signature: r.signature as Hex, requested_at: new Date(r.createdAt).toISOString(),
      })),
    };
  }

  /** Publishes an owner's signed consent so sponsors can find it. The contract checks the signature again. */
  async request(body: z.output<typeof requestSchema>): Promise<string | null> {
    const address = this.pool!;
    const call = { address, abi: creditPoolAbi } as const;
    const [owner, nonce, enrolled] = await Promise.all([
      this.client.readContract({ ...call, functionName: "ownerOf", args: [body.agent] }),
      this.client.readContract({ ...call, functionName: "nonces", args: [body.agent] }),
      this.client.readContract({ ...call, functionName: "enrolledAt", args: [body.agent] }),
    ]);
    // Keeps the public list free of throwaway wallets.
    if (enrolled === 0n) return "Open a starter line first. Requests are listed only for agents that have had one.";
    const signer = await recoverTypedDataAddress({ ...vouchConsent(address, { agent: body.agent, limit: body.limit_units, nonce }), signature: body.signature }).catch(() => zeroAddress);
    if (!isAddressEqual(signer, owner)) return "The signature is not from this agent's owner";
    await this.store.saveSponsorRequest({ agent: body.agent, owner, limitUnits: Number(body.limit_units), nonce: nonce.toString(), signature: body.signature });
    return null;
  }

  mount(app: Hono): void {
    app.use("/v1/credit/*", async (c, next) => {
      if (!this.pool) return c.json(fail("Credit lines are not live on this gateway yet."), 503);
      await next();
    });
    app.get("/v1/credit/pool", async (c) => c.json(await this.summary()));
    app.get("/v1/credit/agent/:address", async (c) => {
      const agent = c.req.param("address");
      if (!isAddress(agent, { strict: false })) return c.json(fail("Not an address"), 400);
      return c.json(await this.agent(getAddress(agent)));
    });
    app.post("/v1/credit/requests", async (c) => {
      const parsed = requestSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json(fail(z.prettifyError(parsed.error)), 400);
      const problem = await this.request(parsed.data);
      return problem ? c.json(fail(problem), 400) : c.json({ listed: true }, 201);
    });
  }
}

const requestSchema = z.object({
  agent: z.string().refine((v) => isAddress(v, { strict: false }), "must be an address").transform((v) => getAddress(v)),
  limit_units: z.string().regex(/^\d{1,12}$/).transform((v) => BigInt(v)).refine((v) => v >= CREDIT_RULES.sponsorMin && v <= CREDIT_RULES.lineMax, "must be $25 to $500"),
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/, "must be a 65-byte signature").transform((v) => v as Hex),
});
