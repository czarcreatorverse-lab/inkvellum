import { zeroAddress, type Address, type Hex } from "viem";
import { CREDIT_RULES, LINE_KINDS, type CreditScore, type CreditScoreComponent, type LineKind } from "./credit";

/**
 * The inkVellum Credit Score. A pure function of InkVellumCreditPool and delegated Tydro loan events plus two counts of
 * x402 settlements, so anyone holding the same onchain data gets the same number.
 * Amounts are decimal strings of USDC units, so that events survive JSON unchanged.
 */
export type PoolEvent = { id: string; block: number; logIndex: number; time: number; tx: Hex } & (
  | { type: "LineOpened"; agent: Address; owner: Address; sponsor: Address; kind: number; limit: string; selfBacked: string }
  | { type: "LineRaised"; agent: Address; limit: string }
  | { type: "LineStopped"; agent: Address }
  | { type: "LineClosed"; agent: Address }
  | { type: "InferenceCreditDrawn"; agent: Address; loanId: string; principal: string; fee: string; dueAt: string }
  | { type: "LoanRepaid"; agent: Address; loanId: string; heldSeconds: string; onTime: boolean }
  | { type: "LoanDefaulted"; agent: Address; loanId: string }
  | { type: "TydroBorrow"; agent: Address; delegator: Address; amount: string }
  | { type: "TydroRepay"; agent: Address; delegator: Address; amount: string }
);

export interface LoanRecord {
  id: number; agent: Address; owner: Address; sponsor: Address | null; principal: bigint; fee: bigint; start: number; dueAt: number; drawTx: Hex;
  /** Principal that someone other than the agent's owner stood to lose. */
  atRiskByOthers: bigint;
  status: "open" | "repaid" | "defaulted"; closedAt: number | null; closeTx: Hex | null; onTime: boolean | null; qualified: boolean;
}
export interface LineRecord { agent: Address; owner: Address; sponsor: Address | null; kind: LineKind; limit: bigint; selfBacked: bigint; stopped: boolean }

/** USDC an agent borrowed on Tydro against a sponsor's collateral. Tydro sets no due date. */
export interface TydroLoan { agent: Address; delegator: Address; principal: bigint; owed: bigint; start: number; closedAt: number | null; borrowTx: Hex; closeTx: Hex | null; qualified: boolean }

export interface UsageCounts {
  /** inkVellum calls this wallet paid for with x402 in the last 30 days. */
  paidCalls: number;
  /** Different wallets that paid this one through x402 in the last 30 days. */
  distinctPayers: number;
}

const same = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase();
const DAY = 86_400;
const FULL_AMOUNT = CREDIT_RULES.lineMax; // $500

export function replay(events: readonly PoolEvent[]): { loans: Map<number, LoanRecord>; lines: Map<string, LineRecord>; firstLine: Map<string, number>; tydro: TydroLoan[] } {
  const tydro: TydroLoan[] = [];
  const loans = new Map<number, LoanRecord>();
  const lines = new Map<string, LineRecord>();
  const firstLine = new Map<string, number>();
  for (const e of [...events].sort((a, b) => a.block - b.block || a.logIndex - b.logIndex)) {
    const key = e.agent.toLowerCase();
    const line = lines.get(key);
    if (e.type === "TydroBorrow") {
      const principal = BigInt(e.amount);
      if (!firstLine.has(key) && principal >= CREDIT_RULES.minDraw) firstLine.set(key, e.time);
      tydro.push({ agent: e.agent, delegator: e.delegator, principal, owed: principal, start: e.time, closedAt: null, borrowTx: e.tx, closeTx: null, qualified: false });
    } else if (e.type === "TydroRepay") {
      // Tydro keeps one debt per sponsor, so repayments are matched to the agent's oldest loans first.
      let left = BigInt(e.amount);
      for (const loan of tydro) {
        if (!left) break;
        if (!loan.owed || !same(loan.agent, e.agent) || !same(loan.delegator, e.delegator)) continue;
        const paid = left < loan.owed ? left : loan.owed;
        left -= paid;
        loan.owed -= paid;
        if (loan.owed) continue;
        loan.closedAt = e.time;
        loan.closeTx = e.tx;
        loan.qualified = loan.principal >= CREDIT_RULES.minDraw && e.time - loan.start >= CREDIT_RULES.qualifyingHold;
      }
    } else if (e.type === "LineOpened") {
      if (!firstLine.has(key)) firstLine.set(key, e.time);
      lines.set(key, {
        agent: e.agent, owner: e.owner, sponsor: e.sponsor === zeroAddress ? null : e.sponsor, kind: LINE_KINDS[e.kind] ?? "none",
        limit: BigInt(e.limit), selfBacked: BigInt(e.selfBacked), stopped: false,
      });
    } else if (e.type === "LineRaised") { if (line) line.limit = BigInt(e.limit); }
    else if (e.type === "LineStopped") { if (line) line.stopped = true; }
    else if (e.type === "LineClosed") lines.delete(key);
    else if (e.type === "InferenceCreditDrawn") {
      const principal = BigInt(e.principal);
      const external = line && !(line.sponsor && (same(line.sponsor, line.owner) || same(line.sponsor, line.agent)));
      loans.set(Number(e.loanId), {
        id: Number(e.loanId), agent: e.agent, owner: line?.owner ?? e.agent, sponsor: line?.sponsor ?? null, principal, fee: BigInt(e.fee), start: e.time, dueAt: Number(e.dueAt), drawTx: e.tx,
        atRiskByOthers: external && line.limit > 0n ? (principal * (line.limit - line.selfBacked)) / line.limit : 0n,
        status: "open", closedAt: null, closeTx: null, onTime: null, qualified: false,
      });
    } else {
      const loan = loans.get(Number(e.loanId));
      if (!loan) continue;
      loan.closedAt = e.time;
      loan.closeTx = e.tx;
      if (e.type === "LoanDefaulted") {
        loan.status = "defaulted";
        loan.onTime = false;
        if (line) line.stopped = true;
      } else {
        loan.status = "repaid";
        loan.onTime = e.onTime;
        loan.qualified = e.onTime && Number(e.heldSeconds) >= CREDIT_RULES.qualifyingHold;
      }
    }
  }
  return { loans, lines, firstLine, tydro };
}

const usd = (units: bigint) => `$${(Number(units) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** Whole points, rounded down, linear up to `full`. */
const scale = (value: bigint, full: bigint, max: number) => Number(((value > full ? full : value) * BigInt(max)) / full);

export function computeScore(wallet: Address, events: readonly PoolEvent[], usage: UsageCounts, nowSeconds: number): CreditScore {
  const { loans, lines, firstLine, tydro } = replay(events);
  const all = [...loans.values()];
  const own = all.filter((l) => same(l.agent, wallet));
  const lastDefault = Math.max(0, ...own.filter((l) => l.status === "defaulted").map((l) => l.closedAt ?? 0));
  const defaults = own.filter((l) => l.status === "defaulted").length;
  // A default wipes the slate: only loans drawn after it count again.
  const good = own.filter((l) => l.status === "repaid" && l.onTime && l.start > lastDefault);
  const since = lastDefault ? " since its last default" : "";

  // Borrowing on Tydro and repaying at once costs nothing, so only loans held a week count as money at risk.
  const delegated = tydro.filter((l) => l.closedAt !== null && l.start > lastDefault && l.principal >= CREDIT_RULES.minDraw && !same(l.agent, l.delegator));
  const mine = delegated.filter((l) => same(l.agent, wallet));
  const held = mine.filter((l) => l.qualified);

  const atRisk = good.reduce((t, l) => t + l.atRiskByOthers, 0n) + held.reduce((t, l) => t + l.principal, 0n);
  const qualified = good.filter((l) => l.qualified).length + held.length;
  const short = good.length + mine.length - qualified;
  const line = lines.get(wallet.toLowerCase());
  const backed = line?.sponsor && !line.stopped && !same(line.sponsor, line.owner) && !same(line.sponsor, line.agent) ? line.limit : 0n;
  const first = firstLine.get(wallet.toLowerCase());
  const days = first === undefined ? 0 : Math.max(0, Math.floor((nowSeconds - first) / DAY));
  const vouched = all.filter((l) => l.sponsor && same(l.sponsor, wallet) && !same(l.owner, wallet) && !same(l.agent, wallet) && l.status !== "open");
  const backedOnTydro = tydro.filter((l) => l.qualified && same(l.delegator, wallet) && !same(l.agent, wallet));
  const covered = [...vouched, ...backedOnTydro].reduce((t, l) => t + l.principal, 0n);

  const components: CreditScoreComponent[] = [
    { key: "capital_at_risk", label: "Repaid with others’ money at risk", max: 300, points: scale(atRisk, FULL_AMOUNT, 300),
      reason: `${usd(atRisk)} repaid on time${since} that a sponsor or the treasury stood to lose. Full marks at $500.` },
    { key: "qualified_loans", label: "Loans held a week or more", max: 200, points: Math.min(200, qualified * 20 + Math.min(20, short * 2)),
      reason: `${plural(qualified, "loan")} held 7+ days at 20 points, ${short} shorter at 2 points (20 at most).` },
    { key: "sponsor_backing", label: "Backed by an outside sponsor", max: 150, points: scale(backed, FULL_AMOUNT, 150),
      reason: backed ? `A sponsor is backing ${usd(backed)} now. Full marks at $500.` : "No outside sponsor is backing this agent now." },
    { key: "x402_usage", label: "x402 activity, last 30 days", max: 150, points: Math.min(100, usage.paidCalls) + Math.min(50, usage.distinctPayers * 5),
      reason: `${plural(usage.paidCalls, "paid call")} at 1 point (100 at most), and ${plural(usage.distinctPayers, "wallet")} paid it at 5 points (50 at most).` },
    { key: "clean_streak", label: "Account age without a default", max: 100, points: defaults ? 0 : Math.min(100, Math.floor((days * 100) / 90)),
      reason: defaults ? `${plural(defaults, "default")} on record.` : `${plural(days, "day")} since its first line. Full marks at 90.` },
    { key: "vouching", label: "Reliability as a sponsor", max: 100, points: scale(covered, FULL_AMOUNT, 100),
      reason: `${usd(covered)} of loans it vouched for were repaid, or covered from its own stake. Full marks at $500.` },
  ];
  return { total: components.reduce((t, c) => t + c.points, 0), max: 1000, components };
}
