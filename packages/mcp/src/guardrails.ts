import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { canonicalJson, formatAtomic } from "@vellum-ink/config";
import { z } from "zod";

const DAY_MS = 86_400_000;
const LOOP_WINDOW_MS = 10 * 60_000;
const LOOP_LIMIT = 8;

/** What an entry counts against. Each kind has its own MAX_USD_PER_DAY total, so a draw is not counted again when it is spent. */
export type SpendKind = "wallet" | "balance" | "borrow";

export interface Limits { maxPerCall: bigint; maxPerDay: bigint }

/** The call was refused locally. Nothing was signed. */
export class GuardrailError extends Error {}

const ledgerSchema = z.object({
  spends: z.array(z.object({ id: z.string(), amount: z.string().regex(/^\d+$/), at: z.number(), expires: z.number(), kind: z.enum(["wallet", "balance", "borrow"]).default("wallet") })),
  calls: z.array(z.object({ hash: z.string(), at: z.number() })),
  /** What this agent borrowed on Tydro and has not repaid, by sponsor. Tydro itself only knows the sponsor's total. */
  tydro: z.record(z.string(), z.string().regex(/^\d+$/)).default({}),
});

/** Spend and repeat limits, kept on disk so that restarting the agent does not reset them. */
export class Guardrails {
  constructor(readonly limits: Limits, private readonly file: string, private readonly now: () => number = Date.now) {}

  private read(): z.output<typeof ledgerSchema> {
    let text: string;
    try {
      text = readFileSync(this.file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { spends: [], calls: [], tydro: {} };
      throw e;
    }
    const parsed = ledgerSchema.safeParse(tryJson(text));
    // Starting afresh would quietly lift the daily limit.
    if (!parsed.success) throw new GuardrailError(`The spend ledger at ${this.file} is unreadable. Check or delete it to continue.`);
    const now = this.now();
    return {
      spends: parsed.data.spends.filter((s) => s.expires > now),
      calls: parsed.data.calls.filter((c) => c.at > now - LOOP_WINDOW_MS),
      tydro: parsed.data.tydro,
    };
  }
  private write(ledger: z.output<typeof ledgerSchema>) {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(ledger), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }

  /** Counts this request, or refuses it as the 9th identical one in ten minutes. */
  checkLoop(request: { model: string; messages: unknown }): void {
    const ledger = this.read();
    const hash = createHash("sha256").update(canonicalJson({ model: request.model, messages: request.messages })).digest("hex");
    if (ledger.calls.filter((c) => c.hash === hash).length >= LOOP_LIMIT) {
      throw new GuardrailError(`Loop-breaker: this exact prompt was already sent ${LOOP_LIMIT} times in 10 minutes. Change it, or wait.`);
    }
    ledger.calls.push({ hash, at: this.now() });
    this.write(ledger);
  }

  /** Books the full amount of a call before anything is signed. */
  reserve(id: string, amount: bigint, kind: "wallet" | "balance" = "wallet"): void {
    if (amount > this.limits.maxPerCall) throw new GuardrailError(`Quote of $${formatAtomic(amount)} is over MAX_USD_PER_CALL ($${formatAtomic(this.limits.maxPerCall)}).`);
    this.book(id, amount, kind, "This call");
  }

  /**
   * What may still be borrowed today. Borrowing shares MAX_USD_PER_DAY with spending: a draw must fit beside
   * whatever was already borrowed or spent, whichever is larger, so borrowed money is not counted again as it is used.
   */
  borrowLeft(): bigint {
    const { spends } = this.read();
    const [borrowed, spent] = [sum(spends, "borrow"), sum(spends, "wallet") + sum(spends, "balance")];
    const used = borrowed > spent ? borrowed : spent;
    return this.limits.maxPerDay > used ? this.limits.maxPerDay - used : 0n;
  }
  bookDraw(id: string, amount: bigint): void {
    const left = this.borrowLeft();
    if (amount > left) throw new GuardrailError(`This draw would pass MAX_USD_PER_DAY: $${formatAtomic(left)} of $${formatAtomic(this.limits.maxPerDay)} is left for spending and borrowing, and it needs $${formatAtomic(amount)}.`);
    this.book(id, amount, "borrow", "This draw");
  }

  tydroDebt(delegator: string): bigint { return BigInt(this.read().tydro[delegator.toLowerCase()] ?? "0"); }
  /** Adds a draw, or takes off a repayment. Anything repaid beyond the principal was interest. */
  changeTydroDebt(delegator: string, by: bigint): void {
    const ledger = this.read();
    const next = BigInt(ledger.tydro[delegator.toLowerCase()] ?? "0") + by;
    ledger.tydro[delegator.toLowerCase()] = (next > 0n ? next : 0n).toString();
    this.write(ledger);
  }

  /** Books a top-up or a draw. These are larger than a call, so only the daily limit applies. */
  book(id: string, amount: bigint, kind: SpendKind, what: string): void {
    const ledger = this.read();
    const spent = sum(ledger.spends, kind);
    if (spent + amount > this.limits.maxPerDay) {
      throw new GuardrailError(`${what} would pass MAX_USD_PER_DAY: $${formatAtomic(spent)} of $${formatAtomic(this.limits.maxPerDay)} is used, and it needs $${formatAtomic(amount)}.`);
    }
    const at = this.now();
    ledger.spends.push({ id, amount: amount.toString(), at, expires: at + DAY_MS, kind });
    this.write(ledger);
  }

  /** After a failed call the signature stays usable until it expires, so the amount stays booked until then. */
  releaseAt(id: string, time: number): void {
    const ledger = this.read();
    for (const s of ledger.spends) if (s.id === id) s.expires = Math.min(s.expires, time);
    this.write(ledger);
  }

  /** Lowers a booking to what was really charged. */
  settle(id: string, charged: bigint): void {
    const ledger = this.read();
    for (const s of ledger.spends) if (s.id === id && charged < BigInt(s.amount)) s.amount = charged.toString();
    this.write(ledger);
  }

  status() {
    const { spends } = this.read();
    const spent = sum(spends, "wallet");
    const left = this.limits.maxPerDay > spent ? this.limits.maxPerDay - spent : 0n;
    return {
      max_usd_per_call: formatAtomic(this.limits.maxPerCall), max_usd_per_day: formatAtomic(this.limits.maxPerDay),
      spent_last_24h_usd: formatAtomic(spent), remaining_usd: formatAtomic(left),
      spent_from_balance_last_24h_usd: formatAtomic(sum(spends, "balance")), borrowed_last_24h_usd: formatAtomic(sum(spends, "borrow")), identical_calls_allowed_per_10_min: LOOP_LIMIT,
    };
  }
}

const sum = (spends: { amount: string; kind: SpendKind }[], kind: SpendKind) => spends.filter((s) => s.kind === kind).reduce((t, s) => t + BigInt(s.amount), 0n);
function tryJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}
