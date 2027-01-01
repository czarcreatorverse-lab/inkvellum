import { erc20Abi, formatAtomic, ink, USDC } from "@inkvellum/config";
import {
  BaseError, ContractFunctionRevertedError, createPublicClient, createWalletClient, fallback, http, InsufficientFundsError,
  type Account, type Address, type Hex, type PrivateKeyAccount, type PublicClient, type Transport, type WalletClient,
} from "viem";

/** The transaction was refused before it was sent, so nothing changed onchain. */
export class NotSentError extends Error {}

const REASONS: Record<string, string> = {
  NoLine: "This agent has no credit line (or not a starter line). Open one on the /credit page.",
  LineIsStopped: "This credit line has been stopped.", LineExists: "This line is already at $25.", OverLimit: "That is more than the line has left.",
  OverdueLoan: "Repay the overdue loan first.", NotEnoughLiquidity: "The credit pool has no USDC free to lend right now.", NotEnoughReserve: "The treasury reserve cannot back another raise right now.",
  NotQualified: "Not eligible yet: it takes 3 loans held 7+ days and repaid on time, 14 days since the first line, and no defaults.", NotAuthorized: "This wallet does not control that credit line.",
  LoanNotOpen: "That loan is not open.",
  BorrowCapExceeded: "Tydro has reached its limit for USDC borrowing.", CollateralBalanceIsZero: "The sponsor has no collateral on Tydro.",
  CollateralCannotCoverNewBorrow: "The sponsor's collateral on Tydro cannot cover this.", HealthFactorLowerThanLiquidationThreshold: "The sponsor's position on Tydro is too weak for this.",
  InsufficientBorrowAllowance: "The sponsor's allowance for this agent is too small. The sponsor has to approve more on Tydro.",
  NoDebtOfSelectedType: "The sponsor has no USDC debt to repay.", ReserveFrozen: "Tydro has frozen its USDC market.", ReservePaused: "Tydro has paused its USDC market.",
};

/** Turns a revert or an empty gas balance into something an agent can act on. */
export function explain(e: unknown): Error {
  if (e instanceof BaseError) {
    const revert = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    const reason = REASONS[revert?.data?.errorName ?? ""];
    if (reason) return new NotSentError(reason);
    if (e.walk((x) => x instanceof InsufficientFundsError) || /insufficient funds|exceeds the balance/i.test(e.message)) {
      return new NotSentError("This wallet needs a little ETH on Ink: borrowing and repaying are transactions it sends itself.");
    }
    return revert ? new NotSentError(e.shortMessage) : new Error(e.shortMessage);
  }
  return e as Error;
}

/** The agent's own wallet, and how it sends transactions on Ink. */
export class AgentWallet {
  protected readonly reader: PublicClient;
  protected readonly wallet: WalletClient<Transport, typeof ink, Account>;
  constructor(protected readonly account: PrivateKeyAccount, rpcUrls: readonly string[]) {
    const transport = fallback(rpcUrls.map((u) => http(u, { timeout: 10_000 })));
    this.reader = createPublicClient({ chain: ink, transport, pollingInterval: 500 }) as PublicClient;
    this.wallet = createWalletClient({ account, chain: ink, transport });
  }

  walletBalance = (asset: Address): Promise<bigint> => this.reader.readContract({ address: asset, abi: erc20Abi, functionName: "balanceOf", args: [this.account.address] });

  /** Lets `spender` take exactly `amount` of the wallet's USDC, once it is sure the wallet has it. */
  protected async approveUsdc(spender: Address, amount: bigint): Promise<void> {
    const balance = await this.walletBalance(USDC.address);
    if (balance < amount) throw new NotSentError(`Repaying takes $${formatAtomic(amount)} in USDC, but the wallet holds $${formatAtomic(balance)}.`);
    const allowance = await this.reader.readContract({ address: USDC.address, abi: erc20Abi, functionName: "allowance", args: [this.account.address, spender] });
    if (allowance < amount) await this.send(() => this.wallet.writeContract({ address: USDC.address, abi: erc20Abi, functionName: "approve", args: [spender, amount] }), 2);
  }

  protected async send(submit: () => Promise<Hex>, confirmations = 1) {
    try {
      const receipt = await this.reader.waitForTransactionReceipt({ hash: await submit(), timeout: 60_000, confirmations });
      if (receipt.status !== "success") throw new Error(`Transaction ${receipt.transactionHash} was reverted`);
      return receipt;
    } catch (e) {
      throw explain(e);
    }
  }
}
