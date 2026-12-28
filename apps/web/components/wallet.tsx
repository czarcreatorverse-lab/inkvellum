"use client";
import { erc20Abi, explorerTx, ink } from "@vellum-ink/config";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type ReactNode } from "react";
import { http, type Address, type Hex } from "viem";
import { createConfig, injected, useConnect, useConnection, useConnectors, usePublicClient, useSwitchChain, useWriteContract, WagmiProvider } from "wagmi";

const config = createConfig({ chains: [ink], connectors: [injected()], transports: { [ink.id]: http() }, ssr: true });

export function WalletProvider({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  return <WagmiProvider config={config}><QueryClientProvider client={queryClient}>{children}</QueryClientProvider></WagmiProvider>;
}

export type Write = (prompt: string, request: { address: Address; abi: readonly unknown[]; functionName: string; args: readonly unknown[] }) => Promise<Hex>;

/** Runs one or more transactions in order, with a single status line for all of them. */
export function useSteps() {
  const { address, chainId } = useConnection();
  const client = usePublicClient();
  const switchChain = useSwitchChain();
  const write = useWriteContract();
  const queries = useQueryClient();
  const [status, setStatus] = useState<{ text: string; tx?: Hex } | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false); // set at once, unlike state, so a double click cannot borrow twice

  async function run(done: string, steps: (write: Write, approve: (token: Address, spender: Address, amount: bigint) => Promise<void>) => Promise<unknown>) {
    if (!address || !client || running.current) return;
    running.current = true;
    setBusy(true);
    setStatus(null);
    let last: Hex | undefined;
    const send: Write = async (prompt, request) => {
      setStatus({ text: `${prompt} in your wallet` });
      // Simulating first turns a failure into its reason, before any gas is spent.
      await client.simulateContract({ ...request, account: address } as Parameters<typeof client.simulateContract>[0]);
      last = await write.mutateAsync({ ...request, chainId: ink.id } as Parameters<typeof write.mutateAsync>[0]);
      setStatus({ text: "Waiting for Ink", tx: last });
      const receipt = await client.waitForTransactionReceipt({ hash: last });
      if (receipt.status !== "success") throw new Error("The transaction was reverted");
      return last;
    };
    const approve = async (token: Address, spender: Address, amount: bigint) => {
      const allowance = await client.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [address, spender] });
      if (allowance < amount) await send("Approve the exact amount", { address: token, abi: erc20Abi, functionName: "approve", args: [spender, amount] });
    };
    try {
      if (chainId !== ink.id) await switchChain.mutateAsync({ chainId: ink.id });
      await steps(send, approve);
      setStatus({ text: done, tx: last });
      await queries.invalidateQueries();
    } catch (e) {
      setStatus({ text: reasonFor(e) });
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { run, busy, status };
}

const REASONS: Record<string, string> = {
  NotAuthorized: "This wallet does not control that agent. The agent must first name it as its owner.",
  LineExists: "This agent already has a line. Close it first.", NoLine: "This agent has no line of that kind.", LineIsStopped: "This line has been stopped.",
  BondLocked: "The bond can be taken back 4 days after the line opened.", LoansOpen: "Repay the open loans first.", OverLimit: "That is more than the line has left.",
  OverdueLoan: "Repay the overdue loan first.", NotQualified: "This agent does not qualify yet.", NotEnoughLiquidity: "The pool has no USDC free to lend right now.",
  InsufficientBorrowAllowance: "The sponsor’s allowance for this agent is too small.", CollateralCannotCoverNewBorrow: "The sponsor’s collateral cannot cover this.", CollateralBalanceIsZero: "The sponsor has no collateral on Tydro.",
  HealthFactorLowerThanLiquidationThreshold: "The sponsor’s position on Tydro is too weak for this.", BorrowCapExceeded: "Tydro has reached its limit for USDC borrowing.", NoDebtOfSelectedType: "There is no USDC debt to repay.",
  NotEnoughReserve: "The treasury reserve cannot back another raise right now.", NotEnoughStake: "Not enough free sponsor stake.", BadSignature: "That request is no longer valid.",
};
function reasonFor(e: unknown): string {
  const { shortMessage, message } = e as { shortMessage?: string; message?: string };
  for (const [name, text] of Object.entries(REASONS)) if (message?.includes(`${name}(`)) return text;
  return shortMessage ?? message ?? "That did not go through";
}

export function StepStatus({ status }: { status: ReturnType<typeof useSteps>["status"] }) {
  return (
    <p role="status" className="mt-3 text-sm empty:hidden">
      {status && <>{status.text}{status.tx && <> (<a className="link" href={explorerTx(status.tx)}>transaction</a>)</>}</>}
    </p>
  );
}

/** Its children once a wallet is connected; until then, the button that connects one. */
export function Connected({ children }: { children: ReactNode }) {
  const { address } = useConnection();
  const connector = useConnectors()[0];
  const connect = useConnect();
  if (address) return children;
  return (
    <div>
      <button type="button" className="button" disabled={!connector || connect.isPending} onClick={() => connector && connect.mutate({ connector })}>Connect wallet</button>
      {connect.error && <p role="status" className="mt-3 text-sm">No wallet responded. Install a browser wallet and try again.</p>}
    </div>
  );
}
