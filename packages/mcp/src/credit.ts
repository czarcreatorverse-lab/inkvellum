import { creditPoolAbi, creditPoolEvents, formatAtomic } from "@vellum-ink/config";
import { isAddressEqual, parseEventLogs, type Address, type Hex, type PrivateKeyAccount } from "viem";
import { AgentWallet } from "./onchain";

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

export class OnchainCreditLine extends AgentWallet implements CreditLine {
  constructor(private readonly pool: Address, account: PrivateKeyAccount, rpcUrls: readonly string[]) { super(account, rpcUrls); }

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
    await this.approveUsdc(this.pool, owed);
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
}
