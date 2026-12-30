import { formatUnits, maxUint256, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import { TYDRO_POOL, TYDRO_VARIABLE_DEBT_USDC, tydroPoolAbi, USDC } from "./ink";
import type { AgentCredit, CreditScore, PoolCredit } from "./credit";

/**
 * Credit delegation on Tydro, which runs Aave v3. A sponsor with collateral there lets an agent
 * borrow USDC. The agent receives the money and the sponsor owes it, so none of our contracts are involved.
 */
export const variableDebtAbi = parseAbi([
  "function approveDelegation(address delegatee, uint256 amount)",
  "function borrowAllowance(address fromUser, address toUser) view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
]);

export const tydroCreditAbi = parseAbi([
  "function borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf)",
  "function repay(address asset, uint256 amount, uint256 interestRateMode, address onBehalfOf) returns (uint256)",
  "function getUserAccountData(address user) view returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint256 currentLiquidationThreshold, uint256 ltv, uint256 healthFactor)",
  "error BorrowCapExceeded()",
  "error CollateralBalanceIsZero()",
  "error CollateralCannotCoverNewBorrow()",
  "error HealthFactorLowerThanLiquidationThreshold()",
  "error InsufficientBorrowAllowance(address spender, uint256 allowance, uint256 needed)",
  "error NoDebtOfSelectedType()",
  "error ReserveFrozen()",
  "error ReservePaused()",
]);

/** `user` borrowed for `onBehalfOf`; `repayer` paid down the debt of `user`. */
export const tydroCreditEvents = parseAbi([
  "event Borrow(address indexed reserve, address user, address indexed onBehalfOf, uint256 amount, uint8 interestRateMode, uint256 borrowRate, uint16 indexed referralCode)",
  "event Repay(address indexed reserve, address indexed user, address indexed repayer, uint256 amount, bool useATokens)",
]);

export const VARIABLE_RATE = 2n;
/** We refuse to borrow if the sponsor would end up below this. Tydro liquidates below 1. */
export const MIN_HEALTH_FACTOR = 1.5;
/** Delegated loans are counted from here: shortly before this feature went live. */
export const TYDRO_CREDIT_START_BLOCK = 64_940_000n;
export const ALLOWANCE_NOTE = "The allowance is used up as the agent borrows. Repaying lowers the sponsor's debt but does not refill it: the sponsor has to approve again.";

/** USD values have 8 decimals, as Tydro reports them. USDC amounts have 6. */
export interface TydroPosition {
  delegator: Address; agent: Address;
  allowance: bigint; collateral: bigint; debt: bigint; availableBorrows: bigint; liquidationThreshold: bigint;
  /** Everything the sponsor owes in USDC, including what it borrowed itself. */
  usdcDebt: bigint;
  /** Null while the sponsor owes nothing. */
  healthFactor: number | null;
  borrowApr: number;
}

type Reader = Pick<PublicClient, "readContract">;

export async function readBorrowApr(client: Reader): Promise<number> {
  const reserve = await client.readContract({ address: TYDRO_POOL, abi: tydroPoolAbi, functionName: "getReserveData", args: [USDC.address] });
  return Number(formatUnits(reserve.currentVariableBorrowRate, 27));
}

export async function readTydroPosition(client: Reader, delegator: Address, agent: Address): Promise<TydroPosition> {
  const debtToken = { address: TYDRO_VARIABLE_DEBT_USDC, abi: variableDebtAbi } as const;
  const [allowance, usdcDebt, account, borrowApr] = await Promise.all([
    client.readContract({ ...debtToken, functionName: "borrowAllowance", args: [delegator, agent] }),
    client.readContract({ ...debtToken, functionName: "balanceOf", args: [delegator] }),
    client.readContract({ address: TYDRO_POOL, abi: tydroCreditAbi, functionName: "getUserAccountData", args: [delegator] }),
    readBorrowApr(client),
  ]);
  const [collateral, debt, availableBorrows, liquidationThreshold, , health] = account;
  return { delegator, agent, allowance, usdcDebt, collateral, debt, availableBorrows, liquidationThreshold, healthFactor: health === maxUint256 ? null : Number(formatUnits(health, 18)), borrowApr };
}

/** What the agent can borrow now: the smaller of its allowance and the sponsor's borrowing power, in USDC units. */
export const borrowable = (p: TydroPosition): bigint => {
  const power = p.availableBorrows / 100n;
  return p.allowance < power ? p.allowance : power;
};

/** The sponsor's health factor once `amount` more USDC is borrowed, counting USDC as $1. */
export const healthAfter = (p: TydroPosition, amount: bigint): number => {
  const debt = p.debt + amount * 100n;
  return debt === 0n ? Infinity : Number((p.collateral * p.liquidationThreshold) / 10_000n) / Number(debt);
};

const usd8 = (v: bigint) => Number(formatUnits(v, 8)).toFixed(2);

/** GET /v1/credit/tydro */
export interface TydroDelegation {
  mode: "tydro-delegation"; pool: Address; delegator: Address; agent: Address;
  borrowAllowanceUsd: string; effectiveLimitUsd: string; availableBorrowsUsd: string; totalCollateralUsd: string; totalDebtUsd: string; usdcDebtUsd: string;
  healthFactor: number | null; minHealthFactor: number; usdcBorrowApr: number; note: string;
}
export const describeDelegation = (p: TydroPosition): TydroDelegation => ({
  mode: "tydro-delegation", pool: TYDRO_POOL, delegator: p.delegator, agent: p.agent,
  borrowAllowanceUsd: formatUnits(p.allowance, 6), effectiveLimitUsd: formatUnits(borrowable(p), 6), availableBorrowsUsd: usd8(p.availableBorrows),
  totalCollateralUsd: usd8(p.collateral), totalDebtUsd: usd8(p.debt), usdcDebtUsd: formatUnits(p.usdcDebt, 6),
  healthFactor: p.healthFactor, minHealthFactor: MIN_HEALTH_FACTOR, usdcBorrowApr: p.borrowApr, note: ALLOWANCE_NOTE,
});

export interface DelegatedLoan { delegator: Address; principal_usd: string; borrowed_at: string; repaid_at: string | null; qualified: boolean; borrow_tx: Hex; repay_tx: Hex | null }

/** Sent while no InkVellumCreditPool is deployed. `usdcBorrowApr` is null if Ink could not be read. */
interface TydroMode { mode: "tydro-delegation"; pool: Address; usdcBorrowApr: number | null; inkVellumPoolLive: false; tydro?: TydroDelegation }
export interface TydroAgentCredit extends TydroMode { agent: Address; inference_balance_usd: string; score: CreditScore; tydro_loans: DelegatedLoan[] }

/** GET /v1/credit/agent/:address */
export type AgentCreditReply = (AgentCredit & { mode: "inkvellum-pool"; inkVellumPoolLive: true; usdcBorrowApr: number | null; tydro_loans: DelegatedLoan[]; tydro?: TydroDelegation }) | TydroAgentCredit;
/** GET /v1/credit/pool */
export type PoolCreditReply = (PoolCredit & { mode: "inkvellum-pool"; inkVellumPoolLive: true; usdcBorrowApr: number | null; tydro?: TydroDelegation }) | TydroMode;
