import type { InferenceReceipt, PoolEvent } from "@inkvellum/config";
import * as pg from "drizzle-orm/pg-core";
import * as lite from "drizzle-orm/sqlite-core";

/**
 * The two dialects must stay in step. A payment row is the lock on one signed
 * authorization: `pending` while its call runs, deleted if the call fails.
 * `unpaid` is a streamed answer that was never paid for. `failed` is not a lock but a count of answers withheld
 * because the payer took the money away. `uncollected` is a streamed answer we failed to collect a good payment for:
 * still a lock, but not held against the payer.
 */
export type PaymentStatus = "pending" | "settled" | "unpaid" | "failed" | "uncollected";

/** Where a deposit came from. Borrowed credit must never be refunded as cash, so the source is kept. */
export type CreditSource = "topup" | "loan" | "yield";

export const sqliteTables = {
  receipts: lite.sqliteTable("receipts", {
    id: lite.text().primaryKey(),
    body: lite.text({ mode: "json" }).$type<InferenceReceipt>().notNull(),
    payer: lite.text().notNull(),
    tokens: lite.integer().notNull(),
    charged: lite.integer().notNull(),
    createdAt: lite.integer("created_at").notNull(),
  }),
  payments: lite.sqliteTable("payments", {
    id: lite.text().primaryKey(),
    payer: lite.text().notNull(),
    asset: lite.text().notNull(),
    amount: lite.integer().notNull(),
    status: lite.text().$type<PaymentStatus>().notNull(),
    createdAt: lite.integer("created_at").notNull(),
  }),
  // A balance is the sum of its deposits minus what was spent. Each deposit is one insert, so it lands once or not at all.
  deposits: lite.sqliteTable("credit_deposits", {
    id: lite.text().primaryKey(), address: lite.text().notNull(), amount: lite.integer().notNull(), source: lite.text().$type<CreditSource>().notNull(), createdAt: lite.integer("created_at").notNull(),
  }),
  spending: lite.sqliteTable("credit_spending", { address: lite.text().primaryKey(), spent: lite.integer().notNull() }),
  poolEvents: lite.sqliteTable("pool_events", { id: lite.text().primaryKey(), block: lite.integer().notNull(), body: lite.text({ mode: "json" }).$type<PoolEvent>().notNull() }),
  incoming: lite.sqliteTable("x402_incoming", { id: lite.text().primaryKey(), payee: lite.text().notNull(), payer: lite.text().notNull(), time: lite.integer().notNull() }),
  sponsorRequests: lite.sqliteTable("sponsor_requests", {
    agent: lite.text().primaryKey(), owner: lite.text().notNull(), limitUnits: lite.integer("limit_units").notNull(), nonce: lite.text().notNull(), signature: lite.text().notNull(), createdAt: lite.integer("created_at").notNull(),
  }),
  meta: lite.sqliteTable("meta", { key: lite.text().primaryKey(), value: lite.text().notNull() }),
};

const big = (name?: string) => (name ? pg.bigint(name, { mode: "number" }) : pg.bigint({ mode: "number" }));
export const postgresTables = {
  receipts: pg.pgTable("receipts", {
    id: pg.text().primaryKey(),
    body: pg.jsonb().$type<InferenceReceipt>().notNull(),
    payer: pg.text().notNull(),
    tokens: big().notNull(),
    charged: big().notNull(),
    createdAt: big("created_at").notNull(),
  }),
  payments: pg.pgTable("payments", {
    id: pg.text().primaryKey(),
    payer: pg.text().notNull(),
    asset: pg.text().notNull(),
    amount: big().notNull(),
    status: pg.text().$type<PaymentStatus>().notNull(),
    createdAt: big("created_at").notNull(),
  }),
  deposits: pg.pgTable("credit_deposits", {
    id: pg.text().primaryKey(), address: pg.text().notNull(), amount: big().notNull(), source: pg.text().$type<CreditSource>().notNull(), createdAt: big("created_at").notNull(),
  }),
  spending: pg.pgTable("credit_spending", { address: pg.text().primaryKey(), spent: big().notNull() }),
  poolEvents: pg.pgTable("pool_events", { id: pg.text().primaryKey(), block: big().notNull(), body: pg.jsonb().$type<PoolEvent>().notNull() }),
  incoming: pg.pgTable("x402_incoming", { id: pg.text().primaryKey(), payee: pg.text().notNull(), payer: pg.text().notNull(), time: big().notNull() }),
  sponsorRequests: pg.pgTable("sponsor_requests", {
    agent: pg.text().primaryKey(), owner: pg.text().notNull(), limitUnits: big("limit_units").notNull(), nonce: pg.text().notNull(), signature: pg.text().notNull(), createdAt: big("created_at").notNull(),
  }),
  meta: pg.pgTable("meta", { key: pg.text().primaryKey(), value: pg.text().notNull() }),
};

const ddl = (int: string, json: string) => [
  `CREATE TABLE IF NOT EXISTS receipts (id text PRIMARY KEY, body ${json} NOT NULL, payer text NOT NULL, tokens ${int} NOT NULL, charged ${int} NOT NULL, created_at ${int} NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS payments (id text PRIMARY KEY, payer text NOT NULL, asset text NOT NULL, amount ${int} NOT NULL, status text NOT NULL, created_at ${int} NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS payments_payer ON payments (payer, status)`,
  `CREATE INDEX IF NOT EXISTS receipts_payer ON receipts (payer, created_at)`,
  `CREATE TABLE IF NOT EXISTS credit_deposits (id text PRIMARY KEY, address text NOT NULL, amount ${int} NOT NULL, source text NOT NULL, created_at ${int} NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS credit_deposits_address ON credit_deposits (address)`,
  `CREATE TABLE IF NOT EXISTS credit_spending (address text PRIMARY KEY, spent ${int} NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS pool_events (id text PRIMARY KEY, block ${int} NOT NULL, body ${json} NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS x402_incoming (id text PRIMARY KEY, payee text NOT NULL, payer text NOT NULL, time ${int} NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS x402_incoming_payee ON x402_incoming (payee, time)`,
  `CREATE TABLE IF NOT EXISTS sponsor_requests (agent text PRIMARY KEY, owner text NOT NULL, limit_units ${int} NOT NULL, nonce text NOT NULL, signature text NOT NULL, created_at ${int} NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS meta (key text PRIMARY KEY, value text NOT NULL)`,
];
export const sqliteDdl = ddl("integer", "text");
export const postgresDdl = ddl("bigint", "jsonb");
