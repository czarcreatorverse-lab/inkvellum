"use client";
import {
  borrowable, healthAfter, MIN_HEALTH_FACTOR, readTydroPosition, TYDRO_POOL, TYDRO_VARIABLE_DEBT_USDC, tydroCreditAbi, USDC, VARIABLE_RATE, variableDebtAbi, type TydroPosition,
} from "@inkvellum/config";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { formatUnits, getAddress, isAddress, isAddressEqual, parseUnits, type Address } from "viem";
import { useConnection, usePublicClient } from "wagmi";
import { money } from "@/lib/site";
import { mcpConfig } from "@/lib/snippets";
import { Code } from "./code";
import { Pills } from "./ui";
import { Connected, StepStatus, useSteps } from "./wallet";

const LIMITS = [{ value: "5", label: "$5" }, { value: "25", label: "$25" }, { value: "100", label: "$100" }, { value: "custom", label: "Custom" }];
const toUnits = (text: string) => (/^\d{1,9}(\.\d{1,6})?$/.test(text) ? parseUnits(text, 6) : 0n);
const parse = (text: string): Address | undefined => (isAddress(text, { strict: false }) ? getAddress(text) : undefined);
const usdc = (units: bigint) => money(Number(formatUnits(units, 6)));
/** Rounded down, so the page never offers a cent more than Tydro will lend. */
const atMost = (units: bigint) => usdc(units - (units % 10_000n));
/** An unlimited approval would otherwise print as a 60-digit number. */
const allowanceText = (units: bigint) => (units > 10n ** 15n ? "Unlimited" : atMost(units));
const base = (value: bigint) => money(Number(formatUnits(value, 8)));
const health = (n: number | null) => (n === null || n === Infinity ? "No debt" : n > 1_000 ? "Over 1,000" : n.toFixed(2));

/** Live today: a sponsor's Tydro collateral backs an agent's USDC. Every transaction goes straight to Tydro's contracts. */
export function TydroDesk({ apr }: { apr: number | null }) {
  const { address } = useConnection();
  const client = usePublicClient();
  const [agentText, setAgentText] = useState("");
  const [sponsorText, setSponsorText] = useState("");
  const agent = parse(agentText);
  const isAgent = Boolean(agent && address && isAddressEqual(agent, address));
  const sponsor = sponsorText ? parse(sponsorText) : isAgent ? undefined : address;
  const same = Boolean(agent && sponsor && isAddressEqual(agent, sponsor));
  const position = useQuery({
    queryKey: ["tydro", sponsor, agent], enabled: Boolean(client && sponsor && !same), refetchInterval: 15_000,
    queryFn: () => readTydroPosition(client!, sponsor!, agent ?? sponsor!),
  });
  const p = same ? undefined : position.data;
  const rate = p?.borrowApr ?? apr;
  const shared = { agent: same ? undefined : agent, sponsor, isAgent, p };

  return (
    <>
      <section aria-labelledby="live-title" className="frame pad grid gap-6 md:grid-cols-[1fr_auto] md:items-end">
        <div>
          <p className="tag"><span className="size-2 rounded-full bg-violet" aria-hidden="true" />Live on Ink · Audited Aave v3</p>
          <h2 id="live-title" className="mt-4">Lend an agent your credit</h2>
          <p className="mt-3 max-w-[58ch] text-muted">Approve an agent to borrow USDC against your Tydro collateral, up to a limit you set. The agent gets the USDC, and <strong className="text-ink">you owe the debt</strong>.</p>
        </div>
        <dl className="rounded-[22px] bg-violet p-5 text-white md:min-w-56"><dt className="text-sm">USDC borrow rate, variable</dt><dd className="mt-2 font-mono text-4xl tracking-tight tabular-nums">{rate === null ? "Unavailable" : `${(rate * 100).toFixed(2)}%`}</dd></dl>
      </section>

      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <Delegate {...shared} agentText={agentText} setAgentText={setAgentText} />
        <div className="grid min-w-0 content-start gap-3 lg:grid-rows-[auto_1fr]">
          <Status p={p} agent={shared.agent} rate={rate} error={position.isError} />
          <Move {...shared} sponsorText={sponsorText} setSponsorText={setSponsorText} same={same} />
        </div>
      </div>

      <section aria-labelledby="mcp-title" className="mt-3 grid gap-3 lg:grid-cols-[1fr_1.4fr]">
        <div className="frame pad">
          <h2 id="mcp-title" className="text-2xl">Let the agent borrow by itself</h2>
          <p className="mt-3 text-muted">Add this to the agent’s MCP settings. It can then borrow when you ask it to, and repay from its own wallet. The agent needs a little ETH on Ink for these transactions.</p>
          <p className="mt-3 text-muted">Set <code className="font-mono text-sm text-ink">INKVELLUM_AUTO_BORROW</code> to <code className="font-mono text-sm text-ink">true</code> to let it borrow whenever its wallet cannot cover a call. It stops at your daily and total limits, and if your health factor would fall below {MIN_HEALTH_FACTOR}.</p>
        </div>
        <Code label="MCP settings">{mcpConfig({}, { TYDRO_DELEGATOR_ADDRESS: sponsor ?? "0xYourSponsorWallet", CREDIT_RAIL: "tydro", MAX_BORROW_USD: "5", INKVELLUM_AUTO_BORROW: "false" })}</Code>
      </section>
    </>
  );
}

interface Shared { agent?: Address; sponsor?: Address; isAgent: boolean; p?: TydroPosition }

const Rows = ({ rows }: { rows: readonly (readonly [string, ReactNode])[] }) => (
  <dl>{rows.map(([k, v]) => <div key={k} className="flex items-baseline justify-between gap-4 border-b border-rule py-2.5"><dt className="text-muted">{k}</dt><dd className="text-right font-mono">{v}</dd></div>)}</dl>
);
const Warn = ({ children }: { children: ReactNode }) => <p className="mt-4 rounded-[18px] bg-violet-tint px-4 py-3 text-sm">{children}</p>;

function Delegate({ agent, isAgent, p, agentText, setAgentText }: Shared & { agentText: string; setAgentText: (v: string) => void }) {
  const { address } = useConnection();
  const steps = useSteps();
  const [choice, setChoice] = useState("5");
  const [custom, setCustom] = useState("");
  const units = toUnits(choice === "custom" ? custom : choice);
  const mine = p && address && isAddressEqual(p.delegator, address) ? p : undefined;
  const after = mine && healthAfter(mine, units);
  const approve = (amount: bigint, done: string) => steps.run(done, (write) =>
    write("Confirm the limit", { address: TYDRO_VARIABLE_DEBT_USDC, abi: variableDebtAbi, functionName: "approveDelegation", args: [agent!, amount] }));

  return (
    <section aria-labelledby="delegate" className="frame pad flex min-w-0 flex-col gap-6">
      <h2 id="delegate" className="text-2xl">1. Delegate credit</h2>
      <div>
        <label htmlFor="tydro-agent" className="text-sm font-semibold">Agent’s wallet address</label>
        <input id="tydro-agent" className="field mt-3" spellCheck={false} autoComplete="off" placeholder="0x…" value={agentText} onChange={(e) => setAgentText(e.target.value.trim())} aria-describedby="tydro-agent-help" />
        <p id="tydro-agent-help" className="mt-2 text-sm text-muted">{agentText && !parse(agentText) ? "That is not a complete address." : "Only approve a wallet you control or trust. It can borrow without asking you again."}</p>
      </div>
      <div>
        <Pills legend="The most it can borrow" name="tydro-limit" options={LIMITS} value={choice} onChange={setChoice} />
        {choice === "custom" && <input aria-label="Custom limit in dollars" inputMode="decimal" className="field mt-3 max-w-48" placeholder="50" value={custom} onChange={(e) => setCustom(e.target.value.trim())} />}
      </div>
      <Connected>
        <div>
          {isAgent ? <p className="text-sm">You are connected as the agent. Switch to the sponsor’s wallet to approve a limit.</p> : (
            <>
              <Rows rows={[
                ["Your Tydro collateral", mine ? base(mine.collateral) : "Loading"],
                ["Available to borrow", mine ? base(mine.availableBorrows) : "Loading"],
                ["Health factor now", mine ? health(mine.healthFactor) : "Loading"],
                ["If the agent borrows it all", after === undefined || units === 0n ? "–" : health(after)],
              ]} />
              {mine && mine.availableBorrows === 0n && (
                <Warn>This wallet cannot back any borrowing yet. Not every Tydro deposit counts as collateral: right now kBTC does, and so do USDe and sUSDe in Tydro’s efficiency mode. USDC and WETH do not. <a className="link" href="https://app.tydro.com/">Open Tydro</a></Warn>
              )}
              {mine && mine.availableBorrows > 0n && units > 0n && after! < MIN_HEALTH_FACTOR && (
                <Warn>If the agent borrows all of this, your health factor falls to {after!.toFixed(2)}. Below 1, Tydro can sell your collateral. Our tools refuse to borrow past {MIN_HEALTH_FACTOR}, but the agent’s wallet could still do it directly.</Warn>
              )}
              <div className="mt-5 flex flex-wrap items-center gap-3">
                <button type="button" className="button" disabled={steps.busy || !agent || units === 0n || !mine} onClick={() => approve(units, "Limit approved")}>{steps.busy ? "Working…" : "Approve Delegation on Tydro"}</button>
                {agent && mine && mine.allowance > 0n && <button type="button" className="link min-h-11" disabled={steps.busy} onClick={() => approve(0n, "Limit removed")}>Remove the limit</button>}
              </div>
              <StepStatus status={steps.status} />
            </>
          )}
        </div>
      </Connected>
    </section>
  );
}

function Status({ p, agent, rate, error }: { p?: TydroPosition; agent?: Address; rate: number | null; error: boolean }) {
  return (
    <section aria-labelledby="status" className="frame pad min-w-0">
      <h2 id="status" className="text-2xl">2. Allowance and debt</h2>
      <div className="mt-4">
        <Rows rows={[
          ["Allowance left", p && agent ? allowanceText(p.allowance) : "–"],
          ["Agent can borrow now", p && agent ? atMost(borrowable(p)) : "–"],
          ["Sponsor’s USDC debt", p ? usdc(p.usdcDebt) : "–"],
          ["Variable rate", rate === null ? "Unavailable" : `${(rate * 100).toFixed(2)}% a year`],
        ]} />
      </div>
      {error && <Warn>Ink could not be read just now. Trying again.</Warn>}
      <p className="mt-4 text-sm text-muted">Your collateral stays in Tydro’s audited Aave v3 pool and keeps earning its supply rate. Repaying reduces debt; re-approve anytime to refresh allowance.</p>
    </section>
  );
}

function Move({ agent, sponsor, isAgent, p, sponsorText, setSponsorText, same }: Shared & { sponsorText: string; setSponsorText: (v: string) => void; same: boolean }) {
  const steps = useSteps();
  const [amount, setAmount] = useState("5");
  const units = toUnits(amount);
  const risky = p && healthAfter(p, units) < MIN_HEALTH_FACTOR;
  const canBorrow = Boolean(isAgent && sponsor && p && units > 0n && units <= borrowable(p) && !risky);
  const repayUnits = p && units > p.usdcDebt ? p.usdcDebt : units;
  const why = same ? "The agent and sponsor must be different wallets."
    : sponsorText && !sponsor ? "That is not a complete sponsor address."
    : !agent ? "Enter the agent’s address in step 1."
    : !isAgent ? "Connect the agent’s wallet to borrow. Any wallet can repay."
    : !sponsor ? "Enter the sponsor’s address."
    : p && units > borrowable(p) ? `The agent can borrow ${atMost(borrowable(p))} now.`
    : risky ? `This would take the sponsor’s health factor below ${MIN_HEALTH_FACTOR}.` : "";
  return (
    <section aria-labelledby="move" className="frame pad min-w-0">
      <h2 id="move" className="text-2xl">3. Borrow or repay</h2>
      <div className="mt-5 grid gap-4 sm:grid-cols-[1fr_8rem]">
        <div className="min-w-0"><label htmlFor="tydro-sponsor" className="text-sm font-semibold">Sponsor’s address</label><input id="tydro-sponsor" className="field mt-3" spellCheck={false} autoComplete="off" placeholder={sponsor ?? "0x…"} value={sponsorText} onChange={(e) => setSponsorText(e.target.value.trim())} /></div>
        <div><label htmlFor="tydro-amount" className="text-sm font-semibold">USDC</label><input id="tydro-amount" inputMode="decimal" className="field mt-3" value={amount} onChange={(e) => setAmount(e.target.value.trim())} /></div>
      </div>
      <div className="mt-5">
        <Connected>
          <div className="flex flex-wrap gap-3">
            <button type="button" className="button" disabled={steps.busy || !canBorrow} onClick={() => steps.run("Borrowed. The USDC is in the agent’s wallet", (write) =>
              write("Confirm the loan", { address: TYDRO_POOL, abi: tydroCreditAbi, functionName: "borrow", args: [USDC.address, units, VARIABLE_RATE, 0, sponsor!] }))}>Borrow</button>
            <button type="button" className={p && repayUnits > 0n && !steps.busy ? "button-ghost" : "button"} disabled={steps.busy || !p || repayUnits === 0n} onClick={() => steps.run("Repaid", async (write, approve) => {
              await approve(USDC.address, TYDRO_POOL, repayUnits);
              await write("Confirm the repayment", { address: TYDRO_POOL, abi: tydroCreditAbi, functionName: "repay", args: [USDC.address, repayUnits, VARIABLE_RATE, sponsor!] });
            })}>{p && repayUnits > 0n ? `Repay ${usdc(repayUnits)}` : "Nothing to repay"}</button>
          </div>
          {why && <p className="mt-3 text-sm text-muted">{why}</p>}
          <StepStatus status={steps.status} />
        </Connected>
      </div>
    </section>
  );
}
