import { randomUUID } from "node:crypto";
import {
  ALLOWANCE_NOTE, borrowable, creditFee, creditMessage, describeDelegation, findAsset, formatAtomic, healthAfter, INK_NETWORK, MIN_HEALTH_FACTOR, USDC, verifyReceipt,
  type AgentCreditReply, type CatalogResponse, type InferenceReceipt, type PaymentAsset, type ReceiptCheck,
} from "@inkvellum/config";
import { x402Client } from "@x402/core/client";
import { encodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { getAddress, isAddress, parseUnits, type Address, type Hex } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import type { CreditLine } from "./credit";
import { GuardrailError, type Guardrails } from "./guardrails";
import { NotSentError } from "./onchain";
import type { TydroLine } from "./tydro";

/** Where the agent borrows. "auto" tries Tydro first, and the inkVellum pool if Tydro cannot lend. */
export type CreditRail = "tydro" | "inkvellum-pool" | "auto";

export interface ChatMessage { role: string; content?: string | null; [key: string]: unknown }
export interface ChatParams { model: string; messages: ChatMessage[]; max_tokens?: number; reasoning_effort?: string; temperature?: number; tools?: unknown[]; tool_choice?: unknown }
export interface ChatResult { response: Record<string, unknown>; receipt: InferenceReceipt; receiptCheck: ReceiptCheck }

export interface ClientOptions {
  gatewayUrl: string;
  guardrails: Guardrails;
  privateKey?: Hex;
  /** Defaults to USDC. */
  asset?: PaymentAsset;
  /** Pin the router's receipt key. Otherwise it is read from the gateway's discovery document. */
  receiptSigner?: Address;
  fetcher?: typeof fetch;
  /** The agent's credit line. Without it, the borrowing tools explain what to set. */
  credit?: CreditLine;
  /** Borrowing on Tydro against a sponsor's collateral. */
  tydro?: TydroLine;
  /** Defaults to Tydro when `tydro` is given. */
  rail?: CreditRail;
  /** The most the agent may owe at once. Defaults to $5. */
  maxBorrow?: bigint;
  /** Off unless given. */
  autoBorrow?: { chunk: bigint; termDays: number };
  retryMs?: number;
}

export class InkVellumClient {
  readonly guardrails: Guardrails;
  readonly address?: Address;
  private readonly url: string;
  private readonly asset: PaymentAsset;
  private readonly fetcher: typeof fetch;
  private readonly payer?: x402Client;
  private signer?: Address;
  private readonly account?: PrivateKeyAccount;
  private readonly credit?: CreditLine;
  private readonly tydro?: TydroLine;
  private readonly rails: ("tydro" | "inkvellum-pool")[];
  private readonly maxBorrow: bigint;
  private readonly autoBorrow?: { chunk: bigint; termDays: number };
  private readonly retryMs: number;
  private drawing?: Promise<{ rail: string }>;
  private repaying: Promise<unknown> = Promise.resolve();

  constructor(options: ClientOptions) {
    this.url = options.gatewayUrl.replace(/\/$/, "");
    this.guardrails = options.guardrails;
    this.asset = options.asset ?? USDC;
    this.fetcher = options.fetcher ?? fetch;
    this.signer = options.receiptSigner;
    this.credit = options.credit;
    this.tydro = options.tydro;
    const rail = options.rail ?? (options.tydro ? "tydro" : "inkvellum-pool");
    this.rails = rail !== "auto" ? [rail] : [...(options.tydro ? ["tydro" as const] : []), ...(options.credit ? ["inkvellum-pool" as const] : [])];
    this.maxBorrow = options.maxBorrow ?? 5_000_000n;
    this.autoBorrow = options.autoBorrow;
    this.retryMs = options.retryMs ?? 1_000;
    if (options.privateKey) {
      const account = (this.account = privateKeyToAccount(options.privateKey));
      this.address = account.address;
      // The SDK's own $1 cap is off because Guardrails enforces the user's limits before it is called.
      this.payer = x402Client.fromConfig({ schemes: [{ network: INK_NETWORK, client: new ExactEvmScheme(account) }], spendControls: false });
    }
  }

  listModels(): Promise<CatalogResponse> {
    return this.getJson<CatalogResponse>("/v1/models");
  }

  /** The most this request would cost this agent, from its balance or its wallet. Free, and signs nothing. */
  async estimate(params: ChatParams): Promise<{ max_cost_usd: string; spread_bps: number | null; within_call_limit: boolean }> {
    const { challenge, option } = await this.quote(params);
    const inkVellum = challenge.extensions?.inkvellum as { spreadBps?: number } | undefined;
    const price = pricesOf(challenge, option);
    const amount = price.balanceCovers ? price.balance : price.wallet;
    return { max_cost_usd: formatAtomic(amount), spread_bps: inkVellum?.spreadBps ?? null, within_call_limit: amount <= this.guardrails.limits.maxPerCall };
  }

  /**
   * Pays from the prepaid balance when it covers the quote, otherwise from the wallet. With auto-borrow on,
   * an empty wallet borrows and the call carries on: from the wallet after a Tydro draw, since that is real USDC,
   * or from the prepaid balance after an inkVellum pool draw.
   */
  async chat(params: ChatParams): Promise<ChatResult> {
    if (!this.payer) throw new Error("Set AGENT_PRIVATE_KEY to a wallet holding USDC or USD₮0 on Ink to make paid calls.");
    this.guardrails.checkLoop(params); // first, so a runaway loop can never reach the borrowing below
    const { challenge, option } = await this.quote(params);
    const price = pricesOf(challenge, option);
    if (price.balanceCovers) return this.payFromBalance(params, price.balance, 1);

    const line = this.rails[0] === "tydro" ? this.tydro : this.credit;
    if (this.autoBorrow && line) {
      const held = await line.walletBalance(this.asset.address);
      if (held < price.wallet) {
        const needed = this.rails[0] === "tydro" ? price.wallet : price.balance;
        if (needed > this.guardrails.limits.maxPerCall) this.guardrails.reserve(randomUUID(), needed); // throws: do not borrow for a call that will be refused
        // Calls running side by side share one draw.
        this.drawing ??= this.autoDraw(this.rails[0] === "tydro" ? needed - held : needed).finally(() => { this.drawing = undefined; });
        let drawn: { rail: string };
        try { drawn = await this.drawing; }
        catch (e) { throw new Error(`The wallet cannot cover this call, and auto-borrow did not run: ${(e as Error).message}`); }
        if (drawn.rail !== "tydro") return this.payFromBalance(params, price.balance, 20);
        const fresh = await this.quote(params); // the first one may have expired while the draw confirmed
        return this.payFromWallet(params, fresh.challenge, fresh.option);
      }
    }
    return this.payFromWallet(params, challenge, option);
  }

  private async payFromWallet(params: ChatParams, challenge: PaymentRequired, option: PaymentRequirements): Promise<ChatResult> {
    const id = randomUUID();
    this.guardrails.reserve(id, BigInt(option.amount));
    const res = await this.pay(id, "/v1/chat/completions", bodyOf(params), challenge, option);
    return this.readAnswer(res);
  }

  /** Signs the quote and sends it. The amount must already be booked under `id`. */
  private async pay(id: string, path: string, body: string, challenge: PaymentRequired, option: PaymentRequirements): Promise<Response> {
    const signatureExpires = Date.now() + (option.maxTimeoutSeconds + 5) * 1_000;
    let header: string;
    try {
      header = encodePaymentSignatureHeader(await this.payer!.createPaymentPayload({ ...challenge, accepts: [option] }));
    } catch (e) {
      this.guardrails.releaseAt(id, 0); // nothing was sent
      throw e;
    }
    // If this throws, the reply was lost and the payment may have gone through, so it stays booked for the day.
    const res = await this.post(path, body, { "PAYMENT-SIGNATURE": header });
    if (!res.ok) {
      const { message, unpaid } = await refusal(res);
      if (unpaid) this.guardrails.releaseAt(id, signatureExpires);
      throw new Error(`Gateway returned ${res.status}: ${message}`);
    }
    return res;
  }

  /** `attempts` leaves the gateway a few seconds to see a draw that was only just confirmed. */
  private async payFromBalance(params: ChatParams, amount: bigint, attempts: number): Promise<ChatResult> {
    const id = randomUUID();
    this.guardrails.reserve(id, amount, "balance");
    const body = bodyOf(params);
    for (let attempt = 1; ; attempt++) {
      const issuedAt = Date.now();
      const nonce = randomUUID();
      const signature = await this.account!.signMessage({ message: creditMessage(body, issuedAt, nonce) });
      const header = Buffer.from(JSON.stringify({ address: this.address, issuedAt, nonce, signature })).toString("base64");
      const res = await this.post("/v1/chat/completions", body, { "X-Credit-Authorization": header }); // a lost reply stays booked
      if (res.status === 402 && attempt < attempts) { await sleep(this.retryMs); continue; }
      if (!res.ok) {
        const { message, unpaid } = await refusal(res);
        if (unpaid) this.guardrails.releaseAt(id, 0); // the gateway returns the balance of a failed call
        throw new Error(`Gateway returned ${res.status}: ${message}`);
      }
      const result = await this.readAnswer(res);
      this.guardrails.settle(id, parseUnits(result.receipt.pricing.charged_usdc, 6));
      return result;
    }
  }

  private async readAnswer(res: Response): Promise<ChatResult> {
    const header = res.headers.get("x-inference-receipt");
    if (!header) throw new Error("The gateway answered without a receipt");
    const receipt = JSON.parse(header) as InferenceReceipt;
    const response = (await res.json()) as Record<string, unknown>;
    // The answer is paid for by now, so a check that cannot run must not lose it.
    const receiptCheck = await this.checkReceipt(receipt).catch((e: Error): ReceiptCheck => ({ valid: false, reason: `Could not be checked: ${e.message}` }));
    return { response, receipt, receiptCheck };
  }

  /** Buys prepaid credit from the wallet. Calls then cost their metered price instead of the quote. */
  async topUp(amount: bigint): Promise<{ credited_usd: string; balance_usd: string; tx_hash: string }> {
    if (!this.payer) throw new Error("Set AGENT_PRIVATE_KEY to top up.");
    const path = "/v1/credits/topup";
    const body = JSON.stringify({ amount_usd: formatAtomic(amount) });
    const { challenge, option } = await this.quoteFor(path, body);
    if (BigInt(option.amount) !== amount) throw new Error("The gateway asked for a different amount. Nothing was signed.");
    const id = randomUUID();
    this.guardrails.book(id, amount, "wallet", "This top-up");
    return (await (await this.pay(id, path, body, challenge, option)).json()) as { credited_usd: string; balance_usd: string; tx_hash: string };
  }

  /** Borrows the usual chunk, more if the call needs it, or what the daily limit has left when that is less but still covers the call. */
  private autoDraw(shortfall: bigint) {
    const { chunk: usual, termDays } = this.autoBorrow!;
    const cents = ((shortfall + 9_999n) / 10_000n) * 10_000n;
    const chunk = cents > usual ? cents : usual;
    const left = this.guardrails.borrowLeft();
    return this.borrow(this.rails[0] === "tydro" && left < chunk && left >= shortfall ? left : chunk, termDays);
  }

  /** Borrows within MAX_BORROW_USD of total debt and MAX_USD_PER_DAY, on the first rail that can lend. */
  async borrow(amount: bigint, termDays = 7) {
    if (!this.rails.length) this.requireCredit();
    for (const [i, rail] of this.rails.entries()) {
      try {
        return rail === "tydro" ? await this.borrowOnTydro(amount) : await this.borrowFromPool(amount, termDays);
      } catch (e) {
        // Move on only when nothing was sent: otherwise the agent could end up with two debts.
        if (!(e instanceof NotSentError) || i === this.rails.length - 1) throw e;
      }
    }
    throw new Error("No credit rail is set up.");
  }

  private checkDebt(owed: bigint, amount: bigint): void {
    if (owed + amount > this.maxBorrow) {
      throw new GuardrailError(`This draw would pass MAX_BORROW_USD: $${formatAtomic(owed)} is already borrowed, and the limit is $${formatAtomic(this.maxBorrow)}.`);
    }
  }

  private async borrowFromPool(amount: bigint, termDays: number) {
    const credit = this.requireCredit();
    const { available, outstanding } = await credit.position();
    this.checkDebt(outstanding + (this.tydro ? this.guardrails.tydroDebt(this.tydro.delegator) : 0n), amount);
    if (available < amount) throw new NotSentError(`The credit line has $${formatAtomic(available)} available, less than the $${formatAtomic(amount)} needed.`);
    this.guardrails.bookDraw(randomUUID(), amount); // stays booked even if the transaction's fate is unclear
    const loan = await credit.borrow(amount, termDays);
    return { rail: "inkvellum-pool" as const, ...loan, amount_usd: formatAtomic(amount), fee_usd: formatAtomic(creditFee(amount, termDays)), term_days: termDays };
  }

  /** The USDC lands in the agent's wallet; the debt is the sponsor's. */
  private async borrowOnTydro(amount: bigint) {
    const line = this.requireTydro();
    if (this.asset.address !== USDC.address) throw new Error("Tydro lends USDC, so set INKVELLUM_PAY_WITH=USDC to use it.");
    const [position, pool] = await Promise.all([line.position(), this.credit?.position()]);
    this.checkDebt(this.guardrails.tydroDebt(line.delegator) + (pool?.outstanding ?? 0n), amount);
    const need = `$${formatAtomic(amount)}`;
    if (position.allowance < amount) throw new NotSentError(`The sponsor's allowance for this agent has $${formatAtomic(position.allowance)} left, less than the ${need} needed. ${ALLOWANCE_NOTE}`);
    if (borrowable(position) < amount) throw new NotSentError(`The sponsor's collateral on Tydro can only support $${formatAtomic(borrowable(position))} more, less than the ${need} needed.`);
    const health = healthAfter(position, amount);
    if (health < MIN_HEALTH_FACTOR) throw new NotSentError(`Refused: this would leave the sponsor's health factor at ${health.toFixed(2)}, under the ${MIN_HEALTH_FACTOR} minimum. Below 1, Tydro liquidates the sponsor's collateral.`);
    const id = randomUUID();
    this.guardrails.bookDraw(id, amount);
    this.guardrails.changeTydroDebt(line.delegator, amount);
    try {
      const { tx } = await line.borrow(amount);
      return {
        rail: "tydro" as const, tx, amount_usd: formatAtomic(amount), sponsor: line.delegator, variable_apr: position.borrowApr, sponsor_health_factor_after: Number(health.toFixed(2)),
        allowance_left_usd: formatAtomic(position.allowance - amount), note: `The USDC is in the agent's wallet. ${ALLOWANCE_NOTE}`,
      };
    } catch (e) {
      if (e instanceof NotSentError) { // otherwise it may still land, so it stays counted
        this.guardrails.releaseAt(id, 0);
        this.guardrails.changeTydroDebt(line.delegator, -amount);
      }
      throw e;
    }
  }

  /**
   * On Tydro, `amount` defaults to what this agent borrowed and has not repaid. On the inkVellum pool, a loan is repaid whole.
   * One at a time, so that two repayments cannot both count as the same debt.
   */
  repay(params: { loanId?: number; amount?: bigint } = {}) {
    const run = this.repaying.then(() => this.repayNow(params));
    this.repaying = run.catch(() => undefined);
    return run;
  }
  private async repayNow({ loanId, amount }: { loanId?: number; amount?: bigint }) {
    const owed = this.tydro ? this.guardrails.tydroDebt(this.tydro.delegator) : 0n;
    const onTydro = loanId === undefined && this.rails[0] === "tydro" && (this.rails.length === 1 || amount !== undefined || owed > 0n);
    if (!onTydro) {
      if (amount !== undefined) throw new Error("inkVellum pool loans are repaid whole. Give a loan_id instead of an amount.");
      return { rail: "inkvellum-pool" as const, ...(await this.requireCredit().repay(loanId)) };
    }
    const line = this.requireTydro();
    const { usdcDebt } = await line.position();
    if (usdcDebt === 0n) { this.guardrails.changeTydroDebt(line.delegator, -owed); throw new Error("The sponsor owes no USDC on Tydro, so there is nothing to repay."); }
    const wanted = amount ?? owed;
    if (wanted === 0n) throw new Error("No unpaid Tydro borrowing is recorded here. To pay down the sponsor's debt anyway, give amount_usd.");
    const paying = wanted < usdcDebt ? wanted : usdcDebt;
    // Returning what this agent borrowed is always allowed. Anything beyond that is its own money, so the daily limit applies.
    const id = randomUUID();
    if (paying > owed) this.guardrails.book(id, paying - owed, "wallet", "Repaying more than this agent borrowed");
    let done: { tx: Hex; paid: bigint };
    try {
      done = await line.repay(paying);
    } catch (e) {
      if (e instanceof NotSentError) this.guardrails.releaseAt(id, 0); // otherwise it may still land, so it stays counted
      throw e;
    }
    const { tx, paid } = done;
    this.guardrails.settle(id, paid > owed ? paid - owed : 0n);
    this.guardrails.changeTydroDebt(line.delegator, -paid);
    return {
      rail: "tydro" as const, tx, paid_usd: formatAtomic(paid), sponsor: line.delegator, principal_left_usd: formatAtomic(this.guardrails.tydroDebt(line.delegator)),
      note: `Interest builds up on the sponsor's debt, so add a little with amount_usd to cover it. ${ALLOWANCE_NOTE}`,
    };
  }
  upgradeCreditLine() { return this.requireCredit().upgrade(); }

  /** Line, loans, balance, progress and score, as the gateway reports them. */
  creditStatus(address: string | undefined = this.address): Promise<AgentCreditReply> {
    if (!address || !isAddress(address, { strict: false })) throw new Error("Give an agent address, or set AGENT_PRIVATE_KEY.");
    return this.getJson<AgentCreditReply>(`/v1/credit/agent/${address}`);
  }

  /** The Tydro delegation, read straight from Ink rather than through the gateway. Undefined if no sponsor is set. */
  async tydroStatus() {
    if (!this.tydro) return undefined;
    const position = await this.tydro.position();
    const { healthFactor } = position;
    return {
      ...describeDelegation(position), borrowedByThisAgentUsd: formatAtomic(this.guardrails.tydroDebt(this.tydro.delegator)),
      ...(healthFactor !== null && healthFactor < MIN_HEALTH_FACTOR ? { warning: `The sponsor's health factor is ${healthFactor.toFixed(2)}. Borrowing is refused under ${MIN_HEALTH_FACTOR}.` } : {}),
    };
  }

  private requireTydro(): TydroLine {
    if (!this.tydro) throw new Error("Borrowing on Tydro needs TYDRO_DELEGATOR_ADDRESS and AGENT_PRIVATE_KEY.");
    return this.tydro;
  }
  private requireCredit(): CreditLine {
    if (!this.credit) throw new Error("Borrowing needs AGENT_PRIVATE_KEY and TYDRO_DELEGATOR_ADDRESS, a sponsor who approved this agent on Tydro. (inkVellum pool lines need INKVELLUM_CREDIT_POOL_ADDRESS.)");
    return this.credit;
  }

  /** Takes a receipt ID or a whole receipt. The signature is checked here, not by the gateway. */
  async verify(input: string | InferenceReceipt): Promise<{ receipt: InferenceReceipt; check: ReceiptCheck }> {
    let receipt: InferenceReceipt;
    if (typeof input !== "string") receipt = input;
    else if (input.trim().startsWith("{")) receipt = JSON.parse(input) as InferenceReceipt;
    else receipt = (await this.getJson<{ receipt: InferenceReceipt }>(`/v1/receipts/${encodeURIComponent(input.trim())}`)).receipt;
    return { receipt, check: await this.checkReceipt(receipt) };
  }

  private async checkReceipt(receipt: InferenceReceipt): Promise<ReceiptCheck> {
    if (!this.signer) {
      const { receiptSigner } = await this.getJson<{ receiptSigner?: string }>("/.well-known/x402.json");
      if (!receiptSigner || !isAddress(receiptSigner)) return { valid: false, reason: "The gateway publishes no receipt signer" };
      this.signer = getAddress(receiptSigner);
    }
    return verifyReceipt(receipt, this.signer);
  }

  private quote = (params: ChatParams) => this.quoteFor("/v1/chat/completions", bodyOf(params));

  /** Asks for a quote and rejects any option that is not a known stablecoin on Ink. */
  private async quoteFor(path: string, body: string): Promise<{ challenge: PaymentRequired; option: PaymentRequirements }> {
    const res = await this.post(path, body, this.address ? { "X-Payer-Address": this.address } : {});
    if (res.status !== 402) throw new Error(`Expected a quote but the gateway returned ${res.status}: ${await errorMessage(res)}`);
    const challenge = (await res.json()) as PaymentRequired;
    const option = challenge.accepts?.find((a) => a.scheme === "exact" && a.network === INK_NETWORK && findAsset(a.asset)?.address === this.asset.address);
    if (challenge.x402Version !== 2 || !option || !/^\d+$/.test(option.amount)) throw new Error(`The gateway offered no ${this.asset.symbol} payment on Ink`);
    // Sign against the token's known domain, not whatever the server sent.
    return { challenge, option: { ...option, extra: { ...option.extra, ...this.asset.eip712, assetTransferMethod: "eip3009" } } };
  }

  private post(path: string, body: string, headers: Record<string, string>): Promise<Response> {
    return this.fetcher(`${this.url}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body, signal: AbortSignal.timeout(400_000) });
  }
  private async getJson<T>(path: string): Promise<T> {
    const res = await this.fetcher(`${this.url}${path}`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`Gateway returned ${res.status}: ${await errorMessage(res)}`);
    return (await res.json()) as T;
  }
}

/** A wallet pays the quote, which has a minimum. A prepaid balance has none, so the gateway states its price separately. */
function pricesOf(challenge: PaymentRequired, option: PaymentRequirements) {
  const { prepaidBalanceUsd, maxFromBalanceUsd } = (challenge.extensions?.inkvellum ?? {}) as { prepaidBalanceUsd?: string; maxFromBalanceUsd?: string };
  const wallet = BigInt(option.amount);
  const balance = maxFromBalanceUsd ? parseUnits(maxFromBalanceUsd, 6) : wallet;
  return { wallet, balance, balanceCovers: prepaidBalanceUsd !== undefined && parseUnits(prepaidBalanceUsd, 6) >= balance };
}

const bodyOf = (params: ChatParams) => JSON.stringify({ ...params, stream: false });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const errorMessage = async (res: Response) => (await refusal(res)).message;

/** `unpaid` only if the gateway itself says so. A crash, or an error page from something in between, leaves it open. */
async function refusal(res: Response): Promise<{ message: string; unpaid: boolean }> {
  const body = (await res.json().catch(() => null)) as { error?: string | { message?: string }; extensions?: { inkvellum?: { paymentMayLand?: boolean } } } | null;
  const message = typeof body?.error === "string" ? body.error : body?.error?.message;
  return { message: message ?? res.statusText, unpaid: message !== undefined && res.status !== 500 && !body?.extensions?.inkvellum?.paymentMayLand };
}
