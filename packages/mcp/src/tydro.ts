import { readTydroPosition, TYDRO_POOL, tydroCreditAbi, tydroCreditEvents, USDC, VARIABLE_RATE, type TydroPosition } from "@vellum-ink/config";
import { parseEventLogs, type Address, type Hex, type PrivateKeyAccount } from "viem";
import { AgentWallet } from "./onchain";

/** Borrowing on Tydro against a sponsor who called approveDelegation for this agent. */
export interface TydroLine {
  readonly delegator: Address;
  walletBalance(asset: Address): Promise<bigint>;
  position(): Promise<TydroPosition>;
  /** Resolves once the USDC is in the agent's wallet. */
  borrow(amount: bigint): Promise<{ tx: Hex }>;
  /** Pays down the sponsor's USDC debt from the agent's wallet. */
  repay(amount: bigint): Promise<{ tx: Hex; paid: bigint }>;
}

export class OnchainTydroLine extends AgentWallet implements TydroLine {
  constructor(readonly delegator: Address, account: PrivateKeyAccount, rpcUrls: readonly string[]) { super(account, rpcUrls); }

  position = () => readTydroPosition(this.reader, this.delegator, this.account.address);

  async borrow(amount: bigint) {
    // One block more than needed, so that other nodes, such as the gateway's, see the money too.
    const receipt = await this.send(async () => {
      const { request } = await this.reader.simulateContract({ account: this.account, address: TYDRO_POOL, abi: tydroCreditAbi, functionName: "borrow", args: [USDC.address, amount, VARIABLE_RATE, 0, this.delegator] });
      return this.wallet.writeContract(request);
    }, 2);
    return { tx: receipt.transactionHash };
  }

  async repay(amount: bigint) {
    await this.approveUsdc(TYDRO_POOL, amount);
    const receipt = await this.send(async () => {
      const { request } = await this.reader.simulateContract({ account: this.account, address: TYDRO_POOL, abi: tydroCreditAbi, functionName: "repay", args: [USDC.address, amount, VARIABLE_RATE, this.delegator] });
      return this.wallet.writeContract(request);
    });
    const [repaid] = parseEventLogs({ abi: tydroCreditEvents, eventName: "Repay", logs: receipt.logs });
    return { tx: receipt.transactionHash, paid: repaid?.args.amount ?? amount };
  }
}
