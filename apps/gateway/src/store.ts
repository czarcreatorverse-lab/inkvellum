import { randomUUID } from "node:crypto";
import type { InferenceReceipt, PoolEvent, ProtocolStats, UsageCounts } from "@vellum-ink/config";
import { formatAtomic } from "@vellum-ink/config";
import Database from "better-sqlite3";
import { and, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { drizzle as drizzleSqlite, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import pg from "pg";
import { postgresDdl, postgresTables, sqliteDdl, sqliteTables, type CreditSource, type PaymentStatus } from "./schema";

/** Longer than any call can run, so an older `pending` row belongs to a process that died. Also longer than a settled payment can still be claimed. */
const STALE_MS = 30 * 60_000;
const DAY_MS = 86_400_000;

// Both dialects share the query-builder calls used here, so the store is typed once, against SQLite.
type Db = BetterSQLite3Database;
type Tables = typeof sqliteTables;

export class Store {
  constructor(private readonly db: Db, private readonly t: Tables, readonly close: () => Promise<void>) {}

  /** Takes the lock on a payment. False if it was already used. */
  async reservePayment(p: { id: string; payer: string; asset: string; amount: bigint }): Promise<boolean> {
    const { payments } = this.t;
    const now = Date.now();
    await this.db.delete(payments).where(and(eq(payments.id, p.id), eq(payments.status, "pending"), lt(payments.createdAt, now - STALE_MS)));
    const rows = await this.db.insert(payments)
      .values({ id: p.id, payer: p.payer.toLowerCase(), asset: p.asset.toLowerCase(), amount: Number(p.amount), status: "pending", createdAt: now })
      .onConflictDoNothing().returning({ id: payments.id });
    return rows.length === 1;
  }
  async releasePayment(id: string): Promise<void> {
    await this.db.delete(this.t.payments).where(and(eq(this.t.payments.id, id), eq(this.t.payments.status, "pending")));
  }
  async markPayment(id: string, status: PaymentStatus): Promise<void> {
    await this.db.update(this.t.payments).set({ status }).where(eq(this.t.payments.id, id));
  }
  /** Total this wallet has promised to calls that are still running. */
  async pendingTotal(payer: string, asset: string): Promise<bigint> {
    const { payments } = this.t;
    const [row] = await this.db.select({ total: sql<string | number>`coalesce(sum(${payments.amount}), 0)` }).from(payments).where(and(
      eq(payments.payer, payer.toLowerCase()), eq(payments.asset, asset.toLowerCase()), eq(payments.status, "pending"), gte(payments.createdAt, Date.now() - STALE_MS),
    ));
    return BigInt(row?.total ?? 0);
  }
  /** Counts an answer that was withheld because the payer took the money away. */
  async recordFailed(p: { payer: string; asset: string; amount: bigint }): Promise<void> {
    await this.db.insert(this.t.payments).values({
      id: `failed:${randomUUID()}`, payer: p.payer.toLowerCase(), asset: p.asset.toLowerCase(), amount: Number(p.amount), status: "failed", createdAt: Date.now(),
    });
  }
  /** Calls in the last day that this wallet had answered but did not pay for. */
  async recentUnpaid(payer: string): Promise<number> {
    const { payments } = this.t;
    const [row] = await this.db.select({ n: sql<string | number>`count(*)` }).from(payments).where(and(
      eq(payments.payer, payer.toLowerCase()), inArray(payments.status, ["unpaid", "failed"]), gte(payments.createdAt, Date.now() - DAY_MS),
    ));
    return Number(row?.n ?? 0);
  }

  async saveReceipt(receipt: InferenceReceipt, charged: bigint): Promise<void> {
    await this.db.insert(this.t.receipts).values({
      id: receipt.receipt_id, body: receipt, payer: receipt.payer.toLowerCase(), tokens: receipt.tokens.total, charged: Number(charged), createdAt: Date.now(),
    });
  }
  async getReceipt(id: string): Promise<InferenceReceipt | undefined> {
    const [row] = await this.db.select().from(this.t.receipts).where(eq(this.t.receipts.id, id)).limit(1);
    return row?.body;
  }
  async stats(): Promise<ProtocolStats> {
    const { receipts } = this.t;
    const [r] = await this.db.select({
      calls: sql<string | number>`count(*)`,
      tokens: sql<string | number>`coalesce(sum(${receipts.tokens}), 0)`,
      charged: sql<string | number>`coalesce(sum(${receipts.charged}), 0)`,
      payers: sql<string | number>`count(distinct ${receipts.payer})`,
    }).from(receipts);
    return { calls: Number(r?.calls ?? 0), tokens: Number(r?.tokens ?? 0), settled_usd: formatAtomic(BigInt(r?.charged ?? 0)), payers: Number(r?.payers ?? 0) };
  }

  async creditBalance(address: string): Promise<bigint> {
    const { deposits, spending } = this.t;
    const who = address.toLowerCase();
    const [[paidIn], [out]] = await Promise.all([
      this.db.select({ total: sql<string | number>`coalesce(sum(${deposits.amount}), 0)` }).from(deposits).where(eq(deposits.address, who)),
      this.db.select().from(spending).where(eq(spending.address, who)).limit(1),
    ]);
    return BigInt(paidIn?.total ?? 0) - BigInt(out?.spent ?? 0);
  }
  /** Adds a deposit once, however often the same `id` is seen. True if it was new. */
  async deposit(id: string, address: string, amount: bigint, source: CreditSource): Promise<boolean> {
    const rows = await this.db.insert(this.t.deposits).values({ id, address: address.toLowerCase(), amount: Number(amount), source, createdAt: Date.now() })
      .onConflictDoNothing().returning({ id: this.t.deposits.id });
    return rows.length === 1;
  }
  /** One conditional update, so concurrent calls can never spend more than was deposited. */
  async takeCredit(address: string, amount: bigint): Promise<boolean> {
    const { deposits, spending } = this.t;
    const who = address.toLowerCase();
    await this.db.insert(spending).values({ address: who, spent: 0 }).onConflictDoNothing();
    const rows = await this.db.update(spending).set({ spent: sql`${spending.spent} + ${Number(amount)}` }).where(and(
      eq(spending.address, who), sql`${spending.spent} + ${Number(amount)} <= (select coalesce(sum(${deposits.amount}), 0) from ${deposits} where ${deposits.address} = ${who})`,
    )).returning({ address: spending.address });
    return rows.length === 1;
  }
  /** Gives back what a call reserved but did not use. */
  async returnCredit(address: string, amount: bigint): Promise<void> {
    const { spending } = this.t;
    await this.db.update(spending).set({ spent: sql`${spending.spent} - ${Number(amount)}` }).where(eq(spending.address, address.toLowerCase()));
  }

  async savePoolEvent(event: PoolEvent): Promise<void> {
    await this.db.insert(this.t.poolEvents).values({ id: event.id, block: event.block, body: event }).onConflictDoNothing();
  }
  async poolEvents(): Promise<PoolEvent[]> {
    return (await this.db.select({ body: this.t.poolEvents.body }).from(this.t.poolEvents)).map((r) => r.body);
  }
  async saveIncoming(row: { id: string; payee: string; payer: string; time: number }): Promise<void> {
    await this.db.insert(this.t.incoming).values({ ...row, payee: row.payee.toLowerCase(), payer: row.payer.toLowerCase() }).onConflictDoNothing();
  }
  /** x402 activity since `sinceMs`. Calls paid from a balance have no transaction, so they do not count. */
  async usage(address: string, sinceMs: number): Promise<UsageCounts> {
    const { receipts, incoming } = this.t;
    const who = address.toLowerCase();
    const [paid, [payers]] = await Promise.all([
      this.db.select({ body: receipts.body }).from(receipts).where(and(eq(receipts.payer, who), gte(receipts.createdAt, sinceMs))).orderBy(desc(receipts.createdAt)).limit(1_000),
      this.db.select({ n: sql<string | number>`count(distinct ${incoming.payer})` }).from(incoming).where(and(eq(incoming.payee, who), gte(incoming.time, Math.floor(sinceMs / 1000)))),
    ]);
    return { paidCalls: paid.filter((r) => r.body.tx_hash).length, distinctPayers: Number(payers?.n ?? 0) };
  }
  async saveSponsorRequest(r: { agent: string; owner: string; limitUnits: number; nonce: string; signature: string }): Promise<void> {
    const row = { ...r, createdAt: Date.now() };
    await this.db.insert(this.t.sponsorRequests).values(row).onConflictDoUpdate({ target: this.t.sponsorRequests.agent, set: row });
  }
  async sponsorRequests(limit: number) {
    return this.db.select().from(this.t.sponsorRequests).orderBy(desc(this.t.sponsorRequests.createdAt)).limit(limit);
  }
  async deleteSponsorRequest(agent: string): Promise<void> {
    await this.db.delete(this.t.sponsorRequests).where(eq(this.t.sponsorRequests.agent, agent));
  }

  async getMeta(key: string): Promise<string | undefined> {
    const [row] = await this.db.select().from(this.t.meta).where(eq(this.t.meta.key, key)).limit(1);
    return row?.value;
  }
  async setMeta(key: string, value: string): Promise<void> {
    await this.db.insert(this.t.meta).values({ key, value }).onConflictDoUpdate({ target: this.t.meta.key, set: { value } });
  }
}

/** The pool replaces a connection that drops while idle, but it reports that as an error, which would otherwise end the process. */
export function createPool(url: string): pg.Pool {
  const pool = new pg.Pool({ connectionString: url });
  pool.on("error", (e) => console.warn(`[gateway] an idle database connection dropped: ${e.message}`));
  return pool;
}

/** `postgres://…` uses Postgres; `file:./path.db` or `:memory:` uses SQLite. */
export async function openStore(url: string): Promise<Store> {
  if (/^postgres(ql)?:/.test(url)) {
    const pool = createPool(url);
    for (const statement of postgresDdl) await pool.query(statement);
    return new Store(drizzlePg(pool) as unknown as Db, postgresTables as unknown as Tables, () => pool.end());
  }
  const sqlite = new Database(url.replace(/^file:/, ""));
  sqlite.pragma("journal_mode = WAL");
  for (const statement of sqliteDdl) sqlite.exec(statement);
  return new Store(drizzleSqlite(sqlite), sqliteTables, async () => void sqlite.close());
}
