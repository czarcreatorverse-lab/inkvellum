import { parseAbi, sha256, stringToBytes, type Address, type Hex } from "viem";
import { INK_CHAIN_ID } from "./ink";

export const LINE_KINDS = ["none", "starter", "sponsor", "tydro", "seat"] as const;
export type LineKind = (typeof LINE_KINDS)[number];

const DAY = 86_400;
export const CREDIT_TERMS = [7, 14, 30] as const;
/** Mirrors InkVellumCreditPool's constants. Times are in seconds, amounts in USDC units. */
export const CREDIT_RULES = {
  starterBond: 5_000_000n, starterLimit: 5_000_000n, raisedLimit: 25_000_000n, sponsorMin: 25_000_000n, lineMax: 500_000_000n, minDraw: 1_000_000n,
  grace: 3 * DAY, bondLock: 4 * DAY, qualifyingHold: 7 * DAY, qualifyingAge: 14 * DAY, qualifyingLoans: 3,
} as const;

/** 1% per 30 days, pro rata. Integer maths, identical to the contract's. */
export const creditFee = (amount: bigint, termDays: number): bigint => (amount * 100n * BigInt(termDays)) / 300_000n;

export const creditPoolAbi = parseAbi([
  "struct Line { address owner; uint8 kind; bool stopped; uint40 openedAt; address sponsor; uint128 limit; uint128 outstanding; uint128 bond; uint128 reserve; uint256 shares; address escrow; }",
  "struct Loan { address agent; uint40 start; uint40 dueAt; uint8 status; uint128 principal; uint128 fee; uint128 principalOwed; uint128 feeOwed; }",
  "function ownerOf(address agent) view returns (address)",
  "function nonces(address agent) view returns (uint256)",
  "function lineOf(address agent) view returns (Line)",
  "function loanOf(uint256 loanId) view returns (Loan)",
  "function openLoansOf(address agent) view returns (uint256[])",
  "function availableCredit(address agent) view returns (uint256)",
  "function qualifiedLoans(address agent) view returns (uint256)",
  "function largeQualifiedLoans(address agent) view returns (uint256)",
  "function enrolledAt(address agent) view returns (uint256)",
  "function hasCleanRecord(address agent) view returns (bool)",
  "function sponsorShares(address sponsor) view returns (uint256)",
  "function convertToAssets(uint256 shares) view returns (uint256)",
  "function totalAssets() view returns (uint256)",
  "function idleAssets() view returns (uint256)",
  "function lent() view returns (uint256)",
  "function reserveFree() view returns (uint256)",
  "function setOwner(address owner)",
  "function openStarterLine(address agent)",
  "function upgradeStarterLine(address agent)",
  "function openTydroLine(address agent, uint256 vaultShares)",
  "function vouchLine(address agent, uint256 limit, bytes ownerSig)",
  "function depositSponsorStake(uint256 amount)",
  "function withdrawSponsorStake(uint256 amount)",
  "function stopLine(address agent)",
  "function closeLine(address agent)",
  "function borrowForInference(address agent, uint256 amount, uint256 termDays) returns (uint256 loanId)",
  "function repay(uint256 loanId)",
  "function repayFromTydroYield(address agent) returns (uint256 applied, uint256 credited)",
  "function liquidateDefault(uint256 loanId)",
  "function deposit(uint256 assets, address receiver) returns (uint256)",
  "error BondLocked()",
  "error LineExists()",
  "error LineIsStopped()",
  "error LoanNotOpen()",
  "error LoansOpen()",
  "error NoLine()",
  "error NotAuthorized()",
  "error NotEnoughLiquidity()",
  "error NotEnoughReserve()",
  "error NotEnoughStake()",
  "error NotQualified()",
  "error OverLimit()",
  "error OverdueLoan()",
  "error BadSignature()",
  "error BadLimit()",
]);

export const creditPoolEvents = parseAbi([
  "event LineOpened(address indexed agent, address indexed owner, address indexed sponsor, uint8 kind, uint256 limit, uint256 selfBacked)",
  "event LineRaised(address indexed agent, uint256 limit)",
  "event LineStopped(address indexed agent, address by)",
  "event LineClosed(address indexed agent)",
  "event InferenceCreditDrawn(uint256 indexed loanId, address indexed agent, uint256 principal, uint256 fee, uint256 dueAt)",
  "event InferenceCreditFunded(address indexed user, uint256 netCreditUsdc, uint256 protocolFeeUsdc)",
  "event LoanRepaid(uint256 indexed loanId, address indexed agent, uint256 principal, uint256 fee, uint256 heldSeconds, bool onTime)",
  "event LoanDefaulted(uint256 indexed loanId, address indexed agent, address indexed backer, uint256 principalCovered, uint256 feeCovered)",
]);

/** What an agent's owner signs so that a sponsor may back it. Any sponsor can use it, once. */
export const vouchConsent = (pool: Address, message: { agent: Address; limit: bigint; nonce: bigint }) => ({
  domain: { name: "InkVellum Credit Pool", version: "1", chainId: INK_CHAIN_ID, verifyingContract: pool },
  types: { VouchConsent: [{ name: "agent", type: "address" }, { name: "limit", type: "uint256" }, { name: "nonce", type: "uint256" }] },
  primaryType: "VouchConsent",
  message,
} as const);

/** What a wallet signs (EIP-191) to spend its prepaid balance on exactly this request body, once. */
export const creditMessage = (rawBody: string, issuedAt: number, nonce: string) =>
  `inkVellum credit spend v1\nbody-sha256: ${sha256(stringToBytes(rawBody)).slice(2)}\nissued-at: ${issuedAt}\nnonce: ${nonce}`;

export interface CreditScoreComponent { key: string; label: string; points: number; max: number; reason: string }
export interface CreditScore { total: number; max: 1000; components: CreditScoreComponent[] }

export interface CreditLoan {
  id: number; status: "open" | "repaid" | "defaulted"; principal_usd: string; fee_usd: string;
  borrowed_at: string; due_at: string; closed_at: string | null; on_time: boolean | null; qualified: boolean; draw_tx: Hex; close_tx: Hex | null;
}
export interface OpenLoan { id: number; principal_usd: string; owed_usd: string; borrowed_at: string; due_at: string; qualifies_at: string; default_after: string }

/** GET /v1/credit/agent/:address */
export interface AgentCredit {
  agent: Address; owner: Address; pool: Address;
  line: { kind: LineKind; limit_usd: string; outstanding_usd: string; sponsor: Address | null; stopped: boolean; opened_at: string } | null;
  available_credit_usd: string;
  open_loans: OpenLoan[];
  next_due_at: string | null;
  inference_balance_usd: string;
  progress: { qualified_loans: number; large_qualified_loans: number; loans_to_25: number; eligible_for_25_at: string | null; clean_record: boolean };
  score: CreditScore;
  history: CreditLoan[];
}
/** GET /v1/credit/pool */
export interface PoolCredit {
  pool: Address; seat_vault: Address | null; tvl_usd: string; idle_usd: string; lent_usd: string; reserve_free_usd: string;
  active_loans: number; loans_total: number; loans_repaid: number; loans_defaulted: number;
  /** Repaid ÷ finished loans. Null until one has finished. */
  repayment_rate: number | null;
  sponsor_requests: SponsorRequest[];
}
export interface SponsorRequest { agent: Address; owner: Address; limit_usd: string; nonce: string; signature: Hex; requested_at: string }
