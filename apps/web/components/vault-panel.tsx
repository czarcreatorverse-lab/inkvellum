"use client";
import { erc20Abi, explorerAddress, explorerTx, ink, PAYMENT_ASSETS, vellumVaultAbi } from "@vellum-ink/config";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { formatUnits, parseUnits, type Hex } from "viem";
import { useConnect, useConnection, useConnectors, useDisconnect, usePublicClient, useReadContract, useSwitchChain, useWriteContract } from "wagmi";
import { VAULTS } from "@/lib/site";
import { WalletProvider } from "./wallet";

export const VaultPanel = (props: { symbol: string; amount: string }) => <WalletProvider><Panel {...props} /></WalletProvider>;

function Panel({ symbol, amount }: { symbol: string; amount: string }) {
  const asset = PAYMENT_ASSETS.find((a) => a.symbol === symbol)!;
  const vault = VAULTS[symbol];
  const { address, chainId } = useConnection();
  const connectors = useConnectors();
  const connect = useConnect();
  const disconnect = useDisconnect();
  const switchChain = useSwitchChain();
  const write = useWriteContract();
  const client = usePublicClient();
  const queries = useQueryClient();
  const balance = useReadContract({ address: asset.address, abi: erc20Abi, functionName: "balanceOf", args: address && [address], chainId: ink.id, query: { enabled: Boolean(address) } });
  const [status, setStatus] = useState<{ text: string; tx?: Hex } | null>(null);
  const [busy, setBusy] = useState(false);

  const units = /^\d+(\.\d{1,6})?$/.test(amount) ? parseUnits(amount, asset.decimals) : 0n;
  const short = balance.data !== undefined && units > balance.data;

  async function deposit() {
    if (!vault || !address || !client) return;
    setBusy(true);
    try {
      if (chainId !== ink.id) await switchChain.mutateAsync({ chainId: ink.id });
      const allowance = await client.readContract({ address: asset.address, abi: erc20Abi, functionName: "allowance", args: [address, vault] });
      if (allowance < units) {
        setStatus({ text: `Approve ${symbol} in your wallet` });
        const hash = await write.mutateAsync({ address: asset.address, abi: erc20Abi, functionName: "approve", args: [vault, units], chainId: ink.id });
        await client.waitForTransactionReceipt({ hash });
      }
      setStatus({ text: "Confirm the deposit in your wallet" });
      const tx = await write.mutateAsync({ address: vault, abi: vellumVaultAbi, functionName: "deposit", args: [units, address], chainId: ink.id });
      const receipt = await client.waitForTransactionReceipt({ hash: tx });
      setStatus({ text: receipt.status === "success" ? "Deposited" : "The deposit was reverted", tx });
      await queries.invalidateQueries();
    } catch (e) {
      setStatus({ text: (e as { shortMessage?: string }).shortMessage ?? "The deposit did not go through" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="vault" className="sheet mt-16 grid gap-6 p-6 md:grid-cols-[1fr_auto] md:items-center md:p-9">
      <div>
        <h2 id="vault">{vault ? "Deposit to the vault" : "Coming in v1.5 post-audit"}</h2>
        <p className="mt-3 max-w-[58ch] text-wash">
          The vault supplies deposits to Tydro, and only interest above your principal can become credit. Withdrawals rely on Tydro having funds available.
          {!vault && " Deposits stay closed until the contract has been independently audited."}
        </p>
        {vault && <a className="link mt-3 inline-block text-sm" href={explorerAddress(vault)}>View the contract</a>}
        {address && (
          <p className="mt-3 text-sm">
            <span className="font-mono">{address.slice(0, 6)}…{address.slice(-4)}</span> holds {balance.data === undefined ? "…" : Number(formatUnits(balance.data, 6)).toLocaleString("en-US", { maximumFractionDigits: 2 })} {symbol}.{" "}
            <button type="button" className="link min-h-11" onClick={() => disconnect.mutate({})}>Disconnect</button>
          </p>
        )}
        <p role="status" className="mt-2 text-sm empty:hidden">
          {status && <>{status.text}{status.tx && <> (<a className="link" href={explorerTx(status.tx)}>transaction</a>)</>}</>}
          {connect.error && "No wallet responded. Install a browser wallet and try again."}
        </p>
      </div>
      {address || !connectors[0] ? (
        <button type="button" className="button" disabled={!vault || busy || units === 0n || short} onClick={deposit}>
          {!vault ? "Deposits closed" : short ? `Not enough ${symbol}` : busy ? "Working…" : `Deposit ${amount} ${symbol}`}
        </button>
      ) : (
        <button type="button" className="button" disabled={connect.isPending} onClick={() => connect.mutate({ connector: connectors[0]! })}>Connect wallet</button>
      )}
    </section>
  );
}
