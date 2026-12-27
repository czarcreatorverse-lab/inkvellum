import { creditPoolAbi, creditPoolEvents, erc20Abi, formatAtomic, ink, USDC } from "@vellum-ink/config";
import {
  BaseError, ContractFunctionRevertedError, createPublicClient, createWalletClient, fallback, http, InsufficientFundsError, isAddressEqual, parseEventLogs,
  type Address, type Hex, type PrivateKeyAccount,
} from "viem";

export interface CreditPosition { available: bigint; outstanding: bigint }

/** The onchain side of a credit line, for the wallet the agent holds. */
export interface CreditLine {
  walletBalance(asset: Address): Promise<bigint>;
  position(): Promise<CreditPosition>;
  borrow(amount: bigint, termDays: number): Promise<{ loanId: number; tx: Hex; dueAt: string }>;
  /** Repays one loan in full; the oldest if no ID is given. */
  repay(loanId?: number): Promise<{ loanId: number; tx: Hex; paid_usd: string }>;
  upgrade(): Promise<{ tx: Hex }>;
}

const REASONS: Record<string, string> = {
  NoLine: "This agent has no credit line (or not a starter line). Open one on the /credit page.",
  LineIsStopped: "This credit line has been stopped.", LineExists: "This line is already at $25.", OverLimit: "That is more than the line has left.",
  OverdueLoan: "Repay the overdue loan first.", NotEnoughLiquidity: "The credit pool has no USDC free to lend right now.", NotEnoughReserve: "The treasury reserve cannot back another raise right now.",
  NotQualified: "Not eligible yet: it takes 3 loans held 7+ days and repaid on time, 14 days since the first line, and no defaults.", NotAuthorized: "This wallet does not control that credit line.",
  LoanNotOpen: "That loan is not open.",
};

/** Turns a revert or an empty gas balance into something an agent can act on. */
export function explain(e: unknown): Error {
  if (e instanceof BaseError) {
    const revert = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    const reason = REASONS[revert?.data?.errorName ?? ""];
    if (reason) return new Error(reason);
    if (e.walk((x) => x instanceof InsufficientFundsError) || /insufficient funds|exceeds the balance/i.test(e.message)) {
      return new Error("This wallet needs a little ETH on Ink: borrowing and repaying are transactions it sends itself.");
    }
    return new Error(e.shortMessage);
  }
  return e as Error;
}

export class OnchainCreditLine implements CreditLine {
  private readonly reader;
  private readonly wallet;
  constructor(private readonly pool: Address, private readonly account: PrivateKeyAccount, rpcUrls: readonly string[]) {
    const transport = fallback(rpcUrls.map((u) => http(u, { timeout: 10_000 })));
    this.reader = createPublicClient({ chain: ink, transport, pollingInterval: 500 });
    this.wallet = createWalletClient({ account, chain: ink, transport });
  }

  walletBalance = (asset: Address) => this.reader.readContract({ address: asset, abi: erc20Abi, functionName: "balanceOf", args: [this.account.address] });

  async position(): Promise<CreditPosition> {
    const call = { address: this.pool, abi: creditPoolAbi, args: [this.account.address] } as const;
    const [available, line] = await Promise.all([this.reader.readContract({ ...call, functionName: "availableCredit" }), this.reader.readContract({ ...call, functionName: "lineOf" })]);
    return { available, outstanding: line.outstanding };
  }

  async borrow(amount: bigint, termDays: number) {
    const receipt = await this.send(async () => {
      const { request } = await this.reader.simulateContract({ account: this.account, address: this.pool, abi: creditPoolAbi, functionName: "borrowForInference", args: [this.account.address, amount, BigInt(termDays)] });
      return this.wallet.writeContract(request);
    });
    const [drawn] = parseEventLogs({ abi: creditPoolEvents, eventName: "InferenceCreditDrawn", logs: receipt.logs });
    if (!drawn) throw new Error(`The draw in ${receipt.transactionHash} left no record`);
    return { loanId: Number(drawn.args.loanId), tx: receipt.transactionHash, dueAt: new Date(Number(drawn.args.dueAt) * 1000).toISOString() };
  }

  async repay(loanId?: number) {
    const call = { address: this.pool, abi: creditPoolAbi } as const;
    const id = loanId === undefined ? (await this.reader.readContract({ ...call, functionName: "openLoansOf", args: [this.account.address] }))[0] : BigInt(loanId);
    if (id === undefined) throw new Error("No open loans.");
    const loan = await this.reader.readContract({ ...call, functionName: "loanOf", args: [id] }).catch(() => undefined);
    // Paying a stranger's debt is allowed onchain, but an agent talked into it would lose money.
    if (!loan || !isAddressEqual(loan.agent, this.account.address)) throw new Error("That loan does not belong to this agent.");
    const owed = loan.principalOwed + loan.feeOwed;
    if (owed === 0n) throw new Error("That loan is not open.");
    const balance = await this.walletBalance(USDC.address);
    if (balance < owed) throw new Error(`Repaying takes $${formatAtomic(owed)} in USDC, but the wallet holds $${formatAtomic(balance)}.`);
    const allowance = await this.reader.readContract({ address: USDC.address, abi: erc20Abi, functionName: "allowance", args: [this.account.address, this.pool] });
    if (allowance < owed) await this.send(() => this.wallet.writeContract({ address: USDC.address, abi: erc20Abi, functionName: "approve", args: [this.pool, owed] }));
    const receipt = await this.send(async () => {
      const { request } = await this.reader.simulateContract({ account: this.account, ...call, functionName: "repay", args: [id] });
      return this.wallet.writeContract(request);
    });
    return { loanId: Number(id), tx: receipt.transactionHash, paid_usd: formatAtomic(owed) };
  }

  async upgrade() {
    const receipt = await this.send(async () => {
      const { request } = await this.reader.simulateContract({ account: this.account, address: this.pool, abi: creditPoolAbi, functionName: "upgradeStarterLine", args: [this.account.address] });
      return this.wallet.writeContract(request);
    });
    return { tx: receipt.transactionHash };
  }

  private async send(submit: () => Promise<Hex>) {
    try {
      const receipt = await this.reader.waitForTransactionReceipt({ hash: await submit(), timeout: 60_000 });
      if (receipt.status !== "success") throw new Error(`Transaction ${receipt.transactionHash} was reverted`);
      return receipt;
    } catch (e) {
      throw explain(e);
    }
  }
}
