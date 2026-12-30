"use client";
import { CREDIT_RULES, CREDIT_TERMS, creditFee, creditPoolAbi, erc20Abi, ink, USDC, vouchConsent, type AgentCredit } from "@inkvellum/config";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { formatUnits, isAddress, isAddressEqual, parseUnits, type Address } from "viem";
import { useConnection, useReadContract, useSignTypedData } from "wagmi";
import { day, getPoolCredit, getPoolLine, postSponsorRequest } from "@/lib/credit";
import { CREDIT_POOL, money, VAULTS } from "@/lib/site";
import { TydroDesk } from "./tydro-desk";
import { Pills, Tabs } from "./ui";
import { Connected, StepStatus, useSteps, WalletProvider } from "./wallet";

const AMOUNTS = [5, 10, 25, 100];
const DAY_MS = 86_400_000;
const dollars = (units: bigint, digits = 2) => money(Number(units) / 1e6, digits);
const usd = (text: string) => money(Number(text));
const toUnits = (text: string) => (/^\d+(\.\d{1,6})?$/.test(text) ? parseUnits(text, 6) : 0n);

const RAILS = ["Tydro Delegation (Live)", CREDIT_POOL ? "inkVellum Pool v2" : "inkVellum Pool v2 · Post-Audit"] as const;

/** Two ways to borrow: Tydro's own delegation, live now, and our credit pool once it has been audited. */
export function CreditDesk({ renderedAt, apr }: { renderedAt: number; apr: number | null }) {
  const [rail, setRail] = useState(0);
  return (
    <WalletProvider>
      <div className="mt-3"><Tabs id="rail" label="Ways to borrow" items={RAILS} value={rail} onChange={setRail} /></div>
      <div id="rail-panel" role="tabpanel" aria-labelledby={`rail-${rail}`} className="mt-3">{rail === 0 ? <TydroDesk apr={apr} /> : <PoolDesk renderedAt={renderedAt} />}</div>
    </WalletProvider>
  );
}

function PoolDesk({ renderedAt }: { renderedAt: number }) {
  const { address } = useConnection();
  const [typed, setTyped] = useState("");
  const agent = isAddress(typed) ? typed : typed === "" ? address : undefined;
  const credit = useQuery({ queryKey: ["credit", agent], queryFn: () => getPoolLine(agent!), enabled: Boolean(CREDIT_POOL && agent), refetchInterval: 15_000 });
  return (
    <>
      {!CREDIT_POOL && <p className="frame px-6 py-4">Fixed-rate lines at 1% per 30 days. They open once the inkVellum credit pool has been independently audited.</p>}
      <BorrowForm agent={agent} credit={credit.data} renderedAt={renderedAt} />
      {CREDIT_POOL && address && (
        <div className="mt-6 max-w-xl">
          <label htmlFor="agent" className="text-sm font-medium">Agent wallet</label>
          <input id="agent" className="field mt-2" spellCheck={false} placeholder={address} value={typed} onChange={(e) => setTyped(e.target.value.trim())} aria-describedby="agent-help" />
          <p id="agent-help" className="mt-2 text-sm text-muted">{typed && !agent ? "That is not a complete address." : "Leave empty to use your connected wallet."}{credit.error && ` ${credit.error.message}`}</p>
        </div>
      )}
      {credit.data && <LoanStatus credit={credit.data} />}
      <Modes agent={agent} credit={credit.data} />
    </>
  );
}

function BorrowForm({ agent, credit, renderedAt }: { agent?: Address; credit?: AgentCredit; renderedAt: number }) {
  const [amount, setAmount] = useState(5);
  const [term, setTerm] = useState<number>(7);
  const [now, setNow] = useState(renderedAt); // then corrected from the reader's clock
  useEffect(() => setNow(Date.now()), []);
  const steps = useSteps();

  const units = BigInt(amount) * 1_000_000n;
  const fee = creditFee(units, term);
  const available = credit ? toUnits(credit.available_credit_usd) : 0n;
  const balance = credit ? Number(credit.inference_balance_usd) : 0;
  const label = !credit ? "Loading your line" : !credit.line ? "Open a line below first" : units > available ? `${dollars(available)} available` : `Borrow ${money(amount, 0)}`;

  return (
    <section aria-label="Borrow" className="frame pad mt-3 grid gap-10 md:grid-cols-2">
      <div className="grid content-start gap-8">
        <Pills legend="Amount" name="amount" options={AMOUNTS.map((v) => ({ value: v, label: `$${v}` }))} value={amount} onChange={setAmount} />
        <Pills legend="Repay within" name="term" options={CREDIT_TERMS.map((v) => ({ value: v as number, label: `${v} days` }))} value={term} onChange={setTerm} />
      </div>
      <div>
        <p className="text-sm font-semibold">Check and borrow</p>
        <dl className="mt-3">
          {([
            ["AI balance after", money(balance + amount)],
            ["Fee (1% per 30 days)", dollars(fee, 4)],
            ["You repay", dollars(units + fee, 4)],
            ["Due (UTC)", day(now + term * DAY_MS)],
          ] as const).map(([k, v]) => (
            <div key={k} className="flex items-baseline justify-between gap-4 border-b border-rule py-2.5"><dt className="text-muted">{k}</dt><dd className="font-mono">{v}</dd></div>
          ))}
        </dl>
        <p className="mt-3 text-sm text-muted">The fee is owed in full even if you repay early. More than 3 days late, the line’s backing covers the loan and the agent’s record shows a default.</p>
        <div className="mt-5">
          {!CREDIT_POOL ? <button type="button" className="button" disabled>Opens after the audit</button> : (
            <Connected>
              <button type="button" className="button" disabled={steps.busy || !credit?.line || units > available} onClick={() => steps.run("Added to the agent’s AI balance", (write) =>
                write("Confirm the loan", { address: CREDIT_POOL!, abi: creditPoolAbi, functionName: "borrowForInference", args: [agent!, units, BigInt(term)] }))}>
                {steps.busy ? "Working…" : label}
              </button>
              <StepStatus status={steps.status} />
            </Connected>
          )}
        </div>
      </div>
    </section>
  );
}

/** When each loan starts to count, what is left to level up, and one-click repayment. */
function LoanStatus({ credit }: { credit: AgentCredit }) {
  const steps = useSteps();
  const { progress, line } = credit;
  if (!line) return null;
  const eligibleAt = progress.eligible_for_25_at ? Date.parse(progress.eligible_for_25_at) : Infinity;
  const canRaise = line.kind === "starter" && Number(line.limit_usd) < 25 && progress.loans_to_25 === 0 && progress.clean_record;
  const next = !progress.clean_record ? "A default is on record, so this agent cannot move to a larger treasury-backed line."
    : line.kind === "starter" && Number(line.limit_usd) < 25
      ? progress.loans_to_25 ? `${progress.loans_to_25} more qualifying ${progress.loans_to_25 === 1 ? "loan unlocks" : "loans unlock"} a $25 line, from ${day(eligibleAt)} at the earliest.`
        : eligibleAt > Date.now() ? `This agent can move to a $25 line on ${day(eligibleAt)}.` : "This agent qualifies for a $25 line."
      : `For a $100 line, stake $VLM as a seat, then repay three loans of $25 or more, each held 7 days.`;
  return (
    <section aria-labelledby="loans" className="mt-12">
      <h2 id="loans">{line.stopped ? "Line stopped" : `${usd(line.limit_usd)} line, ${usd(credit.available_credit_usd)} available`}</h2>
      {credit.open_loans.map((loan) => {
        const qualifies = Date.parse(loan.qualifies_at);
        return (
          <div key={loan.id} className="mt-4 flex flex-wrap items-center justify-between gap-4 rounded-[18px] bg-violet-tint p-4">
            <p>
              Loan {loan.id}: <span className="font-mono">{money(Number(loan.owed_usd), 4)}</span> due {day(loan.due_at)}.{" "}
              <span className="text-muted">{Date.parse(loan.default_after) < Date.now() ? "It is past the grace period and can be settled from its backing at any time."
                : qualifies > Date.now() ? `To count toward a higher limit, repay from ${day(qualifies)} until ${day(loan.default_after)}, which includes 3 days of grace.` : `It qualifies now. Repay before ${day(loan.default_after)}.`}</span>
            </p>
            <Connected>
              <button type="button" className="button" disabled={steps.busy} onClick={() => steps.run(`Loan ${loan.id} repaid`, async (write, approve) => {
                await approve(USDC.address, credit.pool, toUnits(loan.owed_usd));
                await write("Confirm the repayment", { address: credit.pool, abi: creditPoolAbi, functionName: "repay", args: [BigInt(loan.id)] });
              })}>Repay {money(Number(loan.owed_usd))}</button>
            </Connected>
          </div>
        );
      })}
      <p className="mt-4 max-w-[62ch]">{next}</p>
      <div className="mt-4 flex flex-wrap gap-3">
        {canRaise && eligibleAt <= Date.now() && <button type="button" className="button" disabled={steps.busy} onClick={() => steps.run("Raised to $25", (write) => write("Confirm the raise", { address: credit.pool, abi: creditPoolAbi, functionName: "upgradeStarterLine", args: [credit.agent] }))}>Raise to $25</button>}
        {line.kind === "tydro" && <button type="button" className="button" disabled={steps.busy} onClick={() => steps.run("Yield applied", (write) => write("Confirm", { address: credit.pool, abi: creditPoolAbi, functionName: "repayFromTydroYield", args: [credit.agent] }))}>Repay from yield</button>}
        {line.kind !== "seat" && credit.open_loans.length === 0 && <button type="button" className="link min-h-11" disabled={steps.busy} onClick={() => steps.run("Line closed and its backing returned", (write) => write("Confirm closing the line", { address: credit.pool, abi: creditPoolAbi, functionName: "closeLine", args: [credit.agent] }))}>Close line and take back the backing</button>}
      </div>
      <StepStatus status={steps.status} />
    </section>
  );
}

const MODES = ["Starter Bond ($5 → $25)", "Vault-Backed", "Sponsor", "$VLM Seat"] as const;
type ModeProps = { agent?: Address; credit?: AgentCredit };

function Modes(props: ModeProps) {
  const [mode, setMode] = useState(0);
  const Panel = [Starter, Tydro, Sponsor, Seat][mode]!;
  return (
    <section aria-labelledby="modes" className="mt-20">
      <h2 id="modes" className="mb-6">Four ways to back a line</h2>
      <Tabs id="mode" label="Ways to back a line" items={MODES} value={mode} onChange={setMode} />
      <div id="mode-panel" role="tabpanel" aria-labelledby={`mode-${mode}`} className="frame pad mt-4"><div className="max-w-3xl"><Panel key={mode} {...props} /></div></div>
    </section>
  );
}

const Live = ({ children }: { children: ReactNode }) => (CREDIT_POOL ? <div className="mt-6"><Connected>{children}</Connected></div> : <p className="mt-6 text-sm text-muted">Opens once the contracts have been independently audited.</p>);

function Starter({ agent, credit }: ModeProps) {
  const { address } = useConnection();
  const steps = useSteps();
  const [owner, setOwner] = useState("");
  return (
    <>
      <p>Post a refundable $5 bond and the agent can borrow $5 at once. After three loans held 7 days or more and repaid on time, and 14 days in all, the line can rise to $25. The bond comes back when you close the line, from 4 days after opening it.</p>
      <Live>
        <button type="button" className="button" disabled={steps.busy || !agent || Boolean(credit?.line)} onClick={() => steps.run("Line opened", async (write, approve) => {
          await approve(USDC.address, CREDIT_POOL!, CREDIT_RULES.starterBond);
          await write("Confirm the $5 bond", { address: CREDIT_POOL!, abi: creditPoolAbi, functionName: "openStarterLine", args: [agent!] });
        })}>{credit?.line ? "This agent has a line" : "Post $5 bond"}</button>
        <details className="mt-6">
          <summary className="cursor-pointer py-2">Does the agent have its own wallet?</summary>
          <p className="mt-2 text-sm text-muted">Connect with the agent’s wallet and name the wallet that will manage its lines. Nobody can open a line for an agent without this.</p>
          <label htmlFor="owner" className="mt-4 block text-sm font-medium">Managing wallet</label>
          <input id="owner" className="field mt-2" spellCheck={false} value={owner} onChange={(e) => setOwner(e.target.value.trim())} />
          <button type="button" className="button mt-3" disabled={steps.busy || !isAddress(owner)} onClick={() => steps.run("Manager set", (write) =>
            write("Confirm", { address: CREDIT_POOL!, abi: creditPoolAbi, functionName: "setOwner", args: [owner] }))}>Let it manage {address?.slice(0, 6)}…</button>
        </details>
        <StepStatus status={steps.status} />
      </Live>
    </>
  );
}

function Tydro({ agent, credit }: ModeProps) {
  const { address } = useConnection();
  const steps = useSteps();
  const vault = VAULTS.USDC;
  const [amount, setAmount] = useState("100");
  const held = useReadContract({ address: vault, abi: erc20Abi, functionName: "balanceOf", args: address && [address], chainId: ink.id, query: { enabled: Boolean(vault && address) } });
  const units = toUnits(amount);
  const limit = units / 2n > CREDIT_RULES.lineMax ? CREDIT_RULES.lineMax : units / 2n;
  return (
    <>
      <p>Lock USDC vault shares and borrow up to half their value, $500 at most. The deposit keeps earning on Tydro, and its interest can pay down the loan. If a loan defaults, only that agent’s locked shares are sold to cover it.</p>
      <label htmlFor="collateral" className="mt-6 block text-sm font-medium">Vault shares to lock (1 share = $1 deposited)</label>
      <input id="collateral" inputMode="decimal" className="field mt-2 max-w-xs" value={amount} onChange={(e) => setAmount(e.target.value.trim())} />
      <p className="mt-2 text-sm">Line: <span className="font-mono">{dollars(limit)}</span>{held.data !== undefined && <span className="text-muted">. You hold {Number(formatUnits(held.data, 6)).toLocaleString("en-US", { maximumFractionDigits: 2 })} shares.</span>}</p>
      <Live>
        <button type="button" className="button" disabled={steps.busy || !vault || !agent || Boolean(credit?.line) || limit < CREDIT_RULES.minDraw || units > (held.data ?? 0n)} onClick={() => steps.run("Line opened", async (write, approve) => {
          await approve(vault!, CREDIT_POOL!, units);
          await write("Confirm locking the shares", { address: CREDIT_POOL!, abi: creditPoolAbi, functionName: "openTydroLine", args: [agent!, units] });
        })}>{credit?.line ? "This agent has a line" : !vault ? "Vault not open yet" : "Lock shares"}</button>
        <StepStatus status={steps.status} />
      </Live>
    </>
  );
}

const Seat = () => (
  <>
    <p>Stake $VLM as a seat for a $50 line. After three loans of $25 or more, each held 7 days and repaid on time, it can rise to $100. If a loan defaults, the stake is slashed.</p>
    <p className="mt-6 text-sm text-muted">Opens once $VLM is live and the contracts have been independently audited.</p>
  </>
);

function Sponsor({ agent, credit }: ModeProps) {
  const { address } = useConnection();
  const steps = useSteps();
  const sign = useSignTypedData();
  const queries = useQueryClient();
  const [limit, setLimit] = useState("50");
  const [notice, setNotice] = useState("");
  const pool = useQuery({ queryKey: ["pool"], queryFn: getPoolCredit, enabled: Boolean(CREDIT_POOL), refetchInterval: 15_000 });
  const read = { address: CREDIT_POOL, abi: creditPoolAbi, chainId: ink.id } as const;
  const shares = useReadContract({ ...read, functionName: "sponsorShares", args: address && [address], query: { enabled: Boolean(CREDIT_POOL && address) } });
  const stake = useReadContract({ ...read, functionName: "convertToAssets", args: shares.data === undefined ? undefined : [shares.data], query: { enabled: shares.data !== undefined } });
  const nonce = useReadContract({ ...read, functionName: "nonces", args: agent && [agent], query: { enabled: Boolean(CREDIT_POOL && agent) } });
  const units = toUnits(limit);
  const isOwner = Boolean(address && credit && isAddressEqual(credit.owner, address));

  async function ask() {
    setNotice("Sign the request in your wallet");
    try {
      const signature = await sign.mutateAsync(vouchConsent(CREDIT_POOL!, { agent: agent!, limit: units, nonce: nonce.data! }));
      await postSponsorRequest({ agent: agent!, limit_units: units.toString(), signature });
      setNotice("Listed for sponsors");
      await queries.invalidateQueries({ queryKey: ["pool"] });
    } catch (e) {
      setNotice((e as { shortMessage?: string }).shortMessage ?? (e as Error).message);
    }
  }

  return (
    <>
      <p>Stake USDC behind an agent you trust, for $25 to $500, and earn 80% of the fees it pays. If it defaults, the loan and its fee come out of your stake and nobody else’s, so back only agents you are willing to pay for.</p>
      <Live>
        <h3>Agents asking for a sponsor</h3>
        {pool.error && <p className="mt-3">{pool.error.message}</p>}
        {pool.data?.sponsor_requests.length === 0 && <p className="mt-3 text-muted">Nobody is asking right now.</p>}
        <ul className="mt-3">
          {pool.data?.sponsor_requests.map((r) => {
            const need = toUnits(r.limit_usd);
            const cover = need + need / 100n + 1_000n; // the largest fee, plus rounding room
            const missing = cover > (stake.data ?? 0n) ? cover - (stake.data ?? 0n) : 0n;
            return (
              <li key={r.agent} className="flex flex-wrap items-center justify-between gap-4 border-b border-rule py-3">
                <span><a className="link font-mono" href={`/credit?agent=${r.agent}#record`}>{r.agent.slice(0, 6)}…{r.agent.slice(-4)}</a> asks for {usd(r.limit_usd)}</span>
                <button type="button" className="button" disabled={steps.busy || stake.data === undefined} onClick={() => steps.run("You are now backing this agent", async (write, approve) => {
                  if (missing > 0n) {
                    await approve(USDC.address, CREDIT_POOL!, missing);
                    await write(`Confirm staking ${dollars(missing)}`, { address: CREDIT_POOL!, abi: creditPoolAbi, functionName: "depositSponsorStake", args: [missing] });
                  }
                  await write("Confirm backing the agent", { address: CREDIT_POOL!, abi: creditPoolAbi, functionName: "vouchLine", args: [r.agent, need, r.signature] });
                })}>Back it with {dollars(cover)}</button>
              </li>
            );
          })}
        </ul>
        {stake.data !== undefined && stake.data > 0n && (
          <p className="mt-4">Your free stake is <span className="font-mono">{dollars(stake.data)}</span>.{" "}
            <button type="button" className="link min-h-11" disabled={steps.busy} onClick={() => steps.run("Stake withdrawn", (write) => write("Confirm the withdrawal", { address: CREDIT_POOL!, abi: creditPoolAbi, functionName: "withdrawSponsorStake", args: [stake.data!] }))}>Withdraw it</button>
          </p>
        )}
        <h3 className="mt-10">Ask for a sponsor</h3>
        <p className="mt-2 text-sm text-muted">Signing is free. The agent needs to have had a line before, and must have none open when a sponsor accepts.</p>
        <label htmlFor="limit" className="mt-4 block text-sm font-medium">Line in dollars, 25 to 500</label>
        <div className="mt-2 flex flex-wrap gap-3">
          <input id="limit" inputMode="decimal" className="field max-w-40" value={limit} onChange={(e) => setLimit(e.target.value.trim())} />
          <button type="button" className="button" disabled={!isOwner || nonce.data === undefined || units < CREDIT_RULES.sponsorMin || units > CREDIT_RULES.lineMax} onClick={ask}>Sign request</button>
        </div>
        <p role="status" className="mt-3 text-sm empty:hidden">{notice}</p>
        <StepStatus status={steps.status} />
      </Live>
    </>
  );
}
