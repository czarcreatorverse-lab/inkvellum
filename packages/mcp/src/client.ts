import { randomUUID } from "node:crypto";
import {
  creditFee, creditMessage, findAsset, formatAtomic, INK_NETWORK, USDC, verifyReceipt, type AgentCredit, type CatalogResponse, type InferenceReceipt, type PaymentAsset, type ReceiptCheck,
} from "@vellum-ink/config";
import { x402Client } from "@x402/core/client";
import { encodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { getAddress, isAddress, parseUnits, type Address, type Hex } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import type { CreditLine } from "./credit";
import { GuardrailError, type Guardrails } from "./guardrails";

export interface ChatMessage { role: string; content?: string | null; [key: string]: unknown }
export interface ChatParams { model: string; messages: ChatMessage[]; max_tokens?: number; temperature?: number; tools?: unknown[]; tool_choice?: unknown }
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
  /** The most the agent may owe at once. Defaults to $5. */
  maxBorrow?: bigint;
  /** Off unless given. */
  autoBorrow?: { chunk: bigint; termDays: number };
  retryMs?: number;
}

export class VellumClient {
  readonly guardrails: Guardrails;
  readonly address?: Address;
  private readonly url: string;
  private readonly asset: PaymentAsset;
  private readonly fetcher: typeof fetch;
  private readonly payer?: x402Client;
  private signer?: Address;
  private readonly account?: PrivateKeyAccount;
  private readonly credit?: CreditLine;
  private readonly maxBorrow: bigint;
  private readonly autoBorrow?: { chunk: bigint; termDays: number };
  private readonly retryMs: number;
  private drawing?: Promise<unknown>;

  constructor(options: ClientOptions) {
    this.url = options.gatewayUrl.replace(/\/$/, "");
    this.guardrails = options.guardrails;
    this.asset = options.asset ?? USDC;
    this.fetcher = options.fetcher ?? fetch;
    this.signer = options.receiptSigner;
    this.credit = options.credit;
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
    const vellum = challenge.extensions?.vellum as { spreadBps?: number } | undefined;
    const price = pricesOf(challenge, option);
    const amount = price.balanceCovers ? price.balance : price.wallet;
    return { max_cost_usd: formatAtomic(amount), spread_bps: vellum?.spreadBps ?? null, within_call_limit: amount <= this.guardrails.limits.maxPerCall };
  }

  /**
   * Pays from the prepaid balance when it covers the quote, otherwise from the wallet. With auto-borrow on,
   * an empty wallet draws on its credit line and the call carries on.
   */
  async chat(params: ChatParams): Promise<ChatResult> {
    if (!this.payer) throw new Error("Set AGENT_PRIVATE_KEY to a wallet holding USDC or USD₮0 on Ink to make paid calls.");
    this.guardrails.checkLoop(params); // first, so a runaway loop can never reach the borrowing below
    const { challenge, option } = await this.quote(params);
    const price = pricesOf(challenge, option);
    if (price.balanceCovers) return this.payFromBalance(params, price.balance, 1);

    if (this.autoBorrow && this.credit && (await this.credit.walletBalance(this.asset.address)) < price.wallet) {
      if (price.balance > this.guardrails.limits.maxPerCall) this.guardrails.reserve(randomUUID(), price.balance, "balance"); // throws: do not borrow for a call that will be refused
      const { chunk, termDays } = this.autoBorrow;
      // Calls running side by side share one draw.
      this.drawing ??= this.borrow(chunk, termDays).finally(() => { this.drawing = undefined; });
      try { await this.drawing; }
      catch (e) { throw new Error(`The wallet cannot cover this call, and auto-borrow did not run: ${(e as Error).message}`); }
      return this.payFromBalance(params, price.balance, 20);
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
    let res: Response;
    try {
      const payment = await this.payer!.createPaymentPayload({ ...challenge, accepts: [option] });
      res = await this.post(path, body, { "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(payment) });
    } catch (e) {
      this.guardrails.releaseAt(id, signatureExpires);
      throw e;
    }
    if (!res.ok) {
      this.guardrails.releaseAt(id, signatureExpires);
      throw new Error(`Gateway returned ${res.status}: ${await errorMessage(res)}`);
    }
    return res;
  }

  /** `attempts` leaves the gateway a few seconds to see a draw that was only just confirmed. */
  private async payFromBalance(params: ChatParams, amount: bigint, attempts: number): Promise<ChatResult> {
    const id = randomUUID();
    this.guardrails.reserve(id, amount, "balance");
    const body = bodyOf(params);
    try {
      for (let attempt = 1; ; attempt++) {
        const issuedAt = Date.now();
        const nonce = randomUUID();
        const signature = await this.account!.signMessage({ message: creditMessage(body, issuedAt, nonce) });
        const header = Buffer.from(JSON.stringify({ address: this.address, issuedAt, nonce, signature })).toString("base64");
        const res = await this.post("/v1/chat/completions", body, { "X-Credit-Authorization": header });
        if (res.status === 402 && attempt < attempts) { await sleep(this.retryMs); continue; }
        if (!res.ok) throw new Error(`Gateway returned ${res.status}: ${await errorMessage(res)}`);
        const result = await this.readAnswer(res);
        this.guardrails.settle(id, parseUnits(result.receipt.pricing.charged_usdc, 6));
        return result;
      }
    } catch (e) {
      this.guardrails.releaseAt(id, Date.now()); // the gateway returns the balance of a failed call
      throw e;
    }
  }

  private async readAnswer(res: Response): Promise<ChatResult> {
    const header = res.headers.get("x-inference-receipt");
    if (!header) throw new Error("The gateway answered without a receipt");
    const receipt = JSON.parse(header) as InferenceReceipt;
    return { response: (await res.json()) as Record<string, unknown>, receipt, receiptCheck: await this.checkReceipt(receipt) };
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

  /** Draws on the agent's own credit line, within MAX_BORROW_USD of total debt and MAX_USD_PER_DAY of draws. */
  async borrow(amount: bigint, termDays: number) {
    const credit = this.requireCredit();
    const { available, outstanding } = await credit.position();
    if (outstanding + amount > this.maxBorrow) {
      throw new GuardrailError(`This draw would pass MAX_BORROW_USD: $${formatAtomic(outstanding)} is already borrowed, and the limit is $${formatAtomic(this.maxBorrow)}.`);
    }
    if (available < amount) throw new Error(`The credit line has $${formatAtomic(available)} available, less than the $${formatAtomic(amount)} needed.`);
    this.guardrails.book(randomUUID(), amount, "borrow", "This draw"); // stays booked even if the transaction's fate is unclear
    const loan = await credit.borrow(amount, termDays);
    return { ...loan, amount_usd: formatAtomic(amount), fee_usd: formatAtomic(creditFee(amount, termDays)), term_days: termDays };
  }
  repay(loanId?: number) { return this.requireCredit().repay(loanId); }
  upgradeCreditLine() { return this.requireCredit().upgrade(); }

  /** Line, loans, balance, progress and score, as the gateway reports them. */
  creditStatus(address: string | undefined = this.address): Promise<AgentCredit> {
    if (!address || !isAddress(address, { strict: false })) throw new Error("Give an agent address, or set AGENT_PRIVATE_KEY.");
    return this.getJson<AgentCredit>(`/v1/credit/agent/${address}`);
  }

  private requireCredit(): CreditLine {
    if (!this.credit) throw new Error("Credit lines need VELLUM_CREDIT_POOL_ADDRESS and AGENT_PRIVATE_KEY.");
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
  const { prepaidBalanceUsd, maxFromBalanceUsd } = (challenge.extensions?.vellum ?? {}) as { prepaidBalanceUsd?: string; maxFromBalanceUsd?: string };
  const wallet = BigInt(option.amount);
  const balance = maxFromBalanceUsd ? parseUnits(maxFromBalanceUsd, 6) : wallet;
  return { wallet, balance, balanceCovers: prepaidBalanceUsd !== undefined && parseUnits(prepaidBalanceUsd, 6) >= balance };
}

const bodyOf = (params: ChatParams) => JSON.stringify({ ...params, stream: false });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function errorMessage(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: string | { message?: string } } | null;
  return typeof body?.error === "string" ? body.error : (body?.error?.message ?? res.statusText);
}
