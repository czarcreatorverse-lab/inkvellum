import { zeroAddress, type Address } from "viem";
import { describe, expect, it } from "vitest";
import { computeScore, creditFee, replay, type PoolEvent } from "../src";

const A: Address = "0x00000000000000000000000000000000000000Aa";
const OWNER: Address = "0x00000000000000000000000000000000000000bb";
const SPONSOR: Address = "0x00000000000000000000000000000000000000cC";
const DAY = 86_400;
const T0 = 1_800_000_000;
const quiet = { paidCalls: 0, distinctPayers: 0 };

let block = 0;
type Body = PoolEvent extends infer E ? (E extends PoolEvent ? Omit<E, "id" | "block" | "logIndex" | "tx"> : never) : never;
const ev = (e: Body) => ({ ...e, id: `${++block}`, block, logIndex: 0, tx: "0x01" }) as PoolEvent;
const open = (kind: number, limit: number, selfBacked: number, sponsor: Address = zeroAddress, day = 0) =>
  ev({ type: "LineOpened", agent: A, owner: OWNER, sponsor, kind, limit: `${limit}000000`, selfBacked: `${selfBacked}000000`, time: T0 + day * DAY });
const draw = (id: number, usd: number, day: number) => ev({ type: "InferenceCreditDrawn", agent: A, loanId: `${id}`, principal: `${usd}000000`, fee: "1", dueAt: `${T0 + (day + 7) * DAY}`, time: T0 + day * DAY });
const repaid = (id: number, held: number, day: number, onTime = true) => ev({ type: "LoanRepaid", agent: A, loanId: `${id}`, heldSeconds: `${held * DAY}`, onTime, time: T0 + day * DAY });
const defaulted = (id: number, day: number) => ev({ type: "LoanDefaulted", agent: A, loanId: `${id}`, time: T0 + day * DAY });
const points = (events: PoolEvent[], day: number, who = A, usage = quiet) =>
  Object.fromEntries(computeScore(who, events, usage, T0 + day * DAY).components.map((c) => [c.key, c.points]));

describe("credit score", () => {
  it("matches the contract's fees", () => {
    expect([7, 14, 30].map((d) => creditFee(100_000_000n, d))).toEqual([233_333n, 466_666n, 1_000_000n]);
  });
  it("is zero for an unknown wallet and explains every component", () => {
    const s = computeScore(A, [], quiet, T0);
    expect(s.total).toBe(0);
    expect(s.components.reduce((t, c) => t + c.max, 0)).toBe(1000);
    expect(s.components.every((c) => c.reason.length > 10)).toBe(true);
  });
  it("gives self-backed loans no capital-at-risk points", () => {
    const p = points([open(1, 5, 5), draw(1, 5, 0), repaid(1, 7, 7), draw(2, 5, 7), repaid(2, 1, 8)], 9);
    expect(p).toMatchObject({ capital_at_risk: 0, qualified_loans: 22, clean_streak: 10 });
  });
  it("counts only the reserve's share of a raised starter line", () => {
    const events = [open(1, 5, 5), ev({ type: "LineRaised", agent: A, limit: "25000000", time: T0 }), draw(1, 25, 0)];
    expect([...replay(events).loans.values()][0]!.atRiskByOthers).toBe(20_000_000n);
  });
  it("scores sponsored loans, and ignores self-sponsoring", () => {
    const real = [open(2, 250, 0, SPONSOR), draw(1, 250, 0), repaid(1, 8, 8)];
    expect(points(real, 8)).toMatchObject({ capital_at_risk: 150, sponsor_backing: 75, vouching: 0 });
    expect(points(real, 8, SPONSOR)).toMatchObject({ vouching: 50, clean_streak: 0 });
    const fake = [open(2, 250, 0, OWNER), draw(1, 250, 0), repaid(1, 8, 8)];
    expect(points(fake, 8)).toMatchObject({ capital_at_risk: 0, sponsor_backing: 0 });
    expect(points(fake, 8, OWNER)).toMatchObject({ vouching: 0 });
  });
  it("wipes earlier history on default, and late loans earn nothing", () => {
    const events = [open(4, 50, 0), draw(1, 50, 0), repaid(1, 7, 7), draw(2, 50, 7), repaid(2, 12, 19, false)];
    expect(points(events, 19)).toMatchObject({ capital_at_risk: 30, qualified_loans: 20 });
    events.push(draw(3, 50, 20), defaulted(3, 31));
    expect(points(events, 40)).toMatchObject({ capital_at_risk: 0, qualified_loans: 0, clean_streak: 0 });
  });
  it("caps every component, and event order in the array does not matter", () => {
    const events = [open(2, 500, 0, SPONSOR)];
    for (let i = 1; i <= 12; i++) events.push(draw(i, 500, i * 8), repaid(i, 8, i * 8 + 8));
    const s = computeScore(A, events, { paidCalls: 9_999, distinctPayers: 9_999 }, T0 + 400 * DAY);
    expect(s.total).toBe(900); // all but vouching
    expect(computeScore(A, [...events].reverse(), { paidCalls: 9_999, distinctPayers: 9_999 }, T0 + 400 * DAY)).toEqual(s);
  });
  it("counts delegated Tydro loans the borrower repaid, oldest first", () => {
    const borrow = (usd: number, day: number, delegator = SPONSOR) => ev({ type: "TydroBorrow", agent: A, delegator, amount: `${usd}000000`, time: T0 + day * DAY });
    const repay = (usd: number, day: number, delegator = SPONSOR) => ev({ type: "TydroRepay", agent: A, delegator, amount: `${usd}000000`, time: T0 + day * DAY });
    const events = [borrow(100, 0), borrow(50, 1), repay(60, 5), repay(41, 8)];
    expect(replay(events).tydro.map((l) => [l.owed, l.closedAt !== null, l.qualified])).toEqual([[0n, true, true], [49_000_000n, false, false]]);
    expect(points(events, 9)).toMatchObject({ capital_at_risk: 60, qualified_loans: 20, sponsor_backing: 0, clean_streak: 10 });
    expect(points(events, 9, SPONSOR)).toMatchObject({ vouching: 20, capital_at_risk: 0 });
    expect(points([borrow(100, 0), repay(100, 9, OWNER)], 9)).toMatchObject({ capital_at_risk: 0, qualified_loans: 0 });
  });
  it("gives almost nothing for borrowing on Tydro and repaying at once", () => {
    const events: PoolEvent[] = [];
    for (let i = 0; i < 30; i++) events.push(ev({ type: "TydroBorrow", agent: A, delegator: SPONSOR, amount: "500000000", time: T0 }), ev({ type: "TydroRepay", agent: A, delegator: SPONSOR, amount: "500000000", time: T0 }));
    events.push(ev({ type: "TydroBorrow", agent: A, delegator: SPONSOR, amount: "10", time: T0 }), ev({ type: "TydroRepay", agent: A, delegator: SPONSOR, amount: "10", time: T0 + 9 * DAY }));
    expect(computeScore(A, events, quiet, T0).total).toBe(20);
    expect(points(events, 0, SPONSOR)).toMatchObject({ vouching: 0 });
  });
});
