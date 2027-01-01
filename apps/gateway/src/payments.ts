import {
  eip3009Abi, erc20Abi, findAsset, ink, INK_NETWORK, PAYMENT_ASSETS, TRANSFER_WITH_AUTHORIZATION_TYPES, type PaymentAsset,
} from "@inkvellum/config";
import type { PaymentPayload, PaymentRequired, PaymentRequirements, SettleResponse, VerifyResponse } from "@x402/core/types";
import { createWalletClient, getAddress, isAddressEqual, isHash, parseAbi, parseEventLogs, parseSignature, recoverTypedDataAddress, type Address, type Hex } from "viem";
import { nonceManager, privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import { inkTransport, type InkClient } from "./chain";
import type { Env } from "./env";

/** Advertised lifetime of a signed payment. Must outlast the slowest call plus settlement. */
const MAX_TIMEOUT_SECONDS = 600;
const SETTLE_MARGIN_SECONDS = 30;
const transferAbi = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);

const hex = z.string().regex(/^0x[0-9a-fA-F]*$/).transform((v) => v as Hex);
const addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform((v) => getAddress(v));
const uint = z.string().regex(/^\d{1,78}$/);
const payloadSchema = z.object({
  x402Version: z.literal(2),
  accepted: z.object({ scheme: z.literal("exact"), network: z.literal(INK_NETWORK), asset: addr, amount: uint, payTo: addr, maxTimeoutSeconds: z.number(), extra: z.record(z.string(), z.unknown()) }),
  payload: z.object({
    signature: hex,
    authorization: z.object({ from: addr, to: addr, value: uint, validAfter: uint, validBefore: uint, nonce: z.string().regex(/^0x[0-9a-fA-F]{64}$/).transform((v) => v as Hex) }),
  }),
});

export interface Payment {
  /** Unique per signed authorization. */
  id: string;
  payer: Address;
  amount: bigint;
  asset: PaymentAsset;
  nonce: Hex;
  authorization: z.output<typeof payloadSchema>["payload"]["authorization"];
  signature: Hex;
  payload: PaymentPayload;
  requirements: PaymentRequirements;
  /** Runs out before a call could finish and settle. Only worth something if it is already on Ink. */
  expiresTooSoon: boolean;
}

export class PaymentError extends Error {}

export function buildRequirements(amount: bigint, payTo: Address): PaymentRequirements[] {
  return PAYMENT_ASSETS.map((asset) => ({
    scheme: "exact", network: INK_NETWORK, asset: asset.address, amount: amount.toString(), payTo, maxTimeoutSeconds: MAX_TIMEOUT_SECONDS,
    extra: { ...asset.eip712, assetTransferMethod: "eip3009" },
  }));
}

export function buildPaymentRequired(args: { url: string; amount: bigint; payTo: Address; error: string; description?: string; extensions: Record<string, unknown> }): PaymentRequired {
  return {
    x402Version: 2,
    error: args.error,
    resource: { url: args.url, description: args.description ?? "inkVellum inference, paid per call", mimeType: "application/json" },
    accepts: buildRequirements(args.amount, args.payTo),
    extensions: args.extensions,
  };
}

/** Decodes a payment header and checks everything that needs no network. */
export async function parsePayment(header: string, payTo: Address, upstreamTimeoutMs: number): Promise<Payment> {
  let raw: PaymentPayload;
  let parsed: z.output<typeof payloadSchema>;
  try {
    raw = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as PaymentPayload;
    parsed = payloadSchema.parse(raw);
  } catch {
    throw new PaymentError("Payment header is not a valid x402 v2 exact/EIP-3009 payload for Ink");
  }
  const { accepted, payload: { authorization, signature } } = parsed;
  const asset = findAsset(accepted.asset);
  if (!asset) throw new PaymentError("Unsupported payment asset");
  if (!isAddressEqual(authorization.to, payTo) || !isAddressEqual(accepted.payTo, payTo)) throw new PaymentError("Payment is addressed to someone else");
  if (authorization.value !== accepted.amount) throw new PaymentError("Signed value does not match the accepted amount");
  const now = Math.floor(Date.now() / 1000);
  if (BigInt(authorization.validAfter) > BigInt(now)) throw new PaymentError("Payment is not valid yet");
  const expiresTooSoon = BigInt(authorization.validBefore) < BigInt(now + Math.ceil(upstreamTimeoutMs / 1000) + SETTLE_MARGIN_SECONDS);
  // Longer signatures come from contract wallets (ERC-1271), which only the chain can check.
  if (signature.length <= 132) {
    const signer = await recoverTypedDataAddress({
      domain: { ...asset.eip712, chainId: ink.id, verifyingContract: asset.address },
      types: TRANSFER_WITH_AUTHORIZATION_TYPES, primaryType: "TransferWithAuthorization",
      message: toMessage(authorization), signature,
    }).catch(() => undefined);
    if (!signer || !isAddressEqual(signer, authorization.from)) throw new PaymentError("Payment signature is invalid");
  }
  const requirements = buildRequirements(BigInt(accepted.amount), payTo).find((r) => r.asset === asset.address)!;
  return {
    id: `${asset.address}:${authorization.from}:${authorization.nonce}`.toLowerCase(),
    payer: authorization.from, amount: BigInt(authorization.value), asset, nonce: authorization.nonce, authorization, signature, payload: raw, requirements, expiresTooSoon,
  };
}

const toMessage = (a: Payment["authorization"]) => ({
  from: a.from, to: a.to, value: BigInt(a.value), validAfter: BigInt(a.validAfter), validBefore: BigInt(a.validBefore), nonce: a.nonce,
});

export interface Facilitator {
  readonly name: string;
  verify(p: Payment): Promise<VerifyResponse>;
  settle(p: Payment): Promise<SettleResponse>;
}

export class HttpFacilitator implements Facilitator {
  readonly name: string;
  constructor(private readonly url: string, private readonly apiKey: string | undefined, private readonly fetcher: typeof fetch) {
    this.name = new URL(url).host;
  }
  verify = (p: Payment) => this.post<VerifyResponse>("verify", p, 10_000, (r) => typeof r.isValid === "boolean");
  settle = (p: Payment) => this.post<SettleResponse>("settle", p, 45_000, (r) => typeof r.success === "boolean");

  private async post<T>(path: string, p: Payment, timeoutMs: number, wellFormed: (r: T) => boolean): Promise<T> {
    const res = await this.fetcher(`${this.url.replace(/\/$/, "")}/${path}`, {
      method: "POST", signal: AbortSignal.timeout(timeoutMs),
      headers: { "content-type": "application/json", ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}) },
      body: JSON.stringify({ x402Version: 2, paymentPayload: p.payload, paymentRequirements: p.requirements }),
    });
    const body = (await res.json().catch(() => null)) as T | null;
    if (!body || !wellFormed(body)) throw new Error(`${this.name} /${path} returned HTTP ${res.status}`);
    return body;
  }
}

/** Submits the transfer from the operator's own gas wallet. The payer still needs no ETH. */
export class SelfFacilitator implements Facilitator {
  readonly name = "self";
  private readonly account;
  private readonly wallet;
  constructor(env: Env, key: Hex, private readonly client: InkClient) {
    this.account = privateKeyToAccount(key, { nonceManager });
    this.wallet = createWalletClient({ account: this.account, chain: ink, transport: inkTransport(env) });
  }
  private simulate(p: Payment) {
    const { v, r, s, yParity } = parseSignature(p.signature);
    const m = toMessage(p.authorization);
    return this.client.simulateContract({
      account: this.account, address: p.asset.address, abi: eip3009Abi, functionName: "transferWithAuthorization",
      args: [m.from, m.to, m.value, m.validAfter, m.validBefore, m.nonce, Number(v ?? BigInt(yParity + 27)), r, s],
    });
  }
  async verify(p: Payment): Promise<VerifyResponse> {
    if (p.signature.length > 132) return { isValid: false, invalidReason: "contract_wallets_need_a_facilitator" };
    try {
      await this.simulate(p);
      return { isValid: true, payer: p.payer };
    } catch (e) {
      const { name, shortMessage } = e as { name?: string; shortMessage?: string };
      if (name !== "ContractFunctionExecutionError") throw e;
      return { isValid: false, invalidReason: shortMessage ?? "transfer_would_revert" };
    }
  }
  async settle(p: Payment): Promise<SettleResponse> {
    const { request } = await this.simulate(p);
    const transaction = await this.wallet.writeContract(request);
    const receipt = await this.client.waitForTransactionReceipt({ hash: transaction, timeout: 45_000 });
    return { success: receipt.status === "success", transaction, network: INK_NETWORK, payer: p.payer };
  }
}

export function createFacilitators(env: Env, client: InkClient, fetcher: typeof fetch): Facilitator[] {
  const out: Facilitator[] = (env.INK_FACILITATOR_URL ?? []).map((url) => new HttpFacilitator(url, env.FACILITATOR_API_KEY, fetcher));
  if (env.SETTLER_PRIVATE_KEY) out.push(new SelfFacilitator(env, env.SETTLER_PRIVATE_KEY, client));
  return out;
}

export class PaymentProcessor {
  constructor(private readonly facilitators: Facilitator[], private readonly client: InkClient) {}

  /** The first facilitator that answers decides. Only outages move on to the next. */
  async verify(p: Payment): Promise<void> {
    for (const f of this.facilitators) {
      let result: VerifyResponse;
      try {
        result = await f.verify(p);
      } catch (e) {
        console.warn(`[gateway] facilitator ${f.name} could not verify: ${(e as Error).message}`);
        continue;
      }
      if (!result.isValid) throw new PaymentError(`Payment rejected: ${result.invalidReason ?? "invalid"}`);
      return;
    }
    throw new FacilitatorsDown();
  }

  /**
   * Checks a payment. Returns its transaction if it already reached us: an earlier attempt may have
   * moved the money and then lost its answer. Null means it is good and still has to be settled.
   */
  async accept(p: Payment): Promise<Hex | null> {
    try {
      if (p.expiresTooSoon) throw new PaymentError("Payment expires too soon to cover the call; sign a new one");
      await this.verify(p);
      return null;
    } catch (e) {
      const landed = e instanceof PaymentError ? await this.findSettlement(p) : null;
      if (landed) return landed;
      throw e;
    }
  }

  /** Whether a failed settlement was the payer's doing: the money is gone, or the signature was spent elsewhere. */
  async payerAtFault(p: Payment): Promise<boolean> {
    try {
      const [balance, used] = await Promise.all([
        this.client.readContract({ address: p.asset.address, abi: erc20Abi, functionName: "balanceOf", args: [p.payer] }),
        this.client.readContract({ address: p.asset.address, abi: eip3009Abi, functionName: "authorizationState", args: [p.payer, p.nonce] }),
      ]);
      return balance < p.amount || used === true;
    } catch {
      return false;
    }
  }

  /** After a failed settlement: its transaction if it landed late, "good" if the failure was ours, or "bad" if the payer's. */
  async recheck(p: Payment): Promise<Hex | "good" | "bad"> {
    try {
      return (await this.accept(p)) ?? "good";
    } catch (e) {
      return e instanceof PaymentError ? "bad" : "good";
    }
  }

  /** Can this wallet cover everything it has promised to calls still in flight? */
  async coversPending(p: Payment, pending: bigint): Promise<boolean> {
    if (pending <= p.amount) return true; // only this call, which verify() already covered
    try {
      return (await this.client.readContract({ address: p.asset.address, abi: erc20Abi, functionName: "balanceOf", args: [p.payer] })) >= pending;
    } catch {
      return false;
    }
  }

  /**
   * The signed nonce makes double-charging impossible, so trying the next facilitator is safe.
   * If one timed out after submitting, the transfer is looked up onchain instead.
   */
  async settle(p: Payment): Promise<Hex | null> {
    for (const f of this.facilitators) {
      try {
        const result = await f.settle(p);
        if (result.success && isHash(result.transaction)) return result.transaction;
        console.warn(`[gateway] ${f.name} did not settle: ${result.errorReason ?? "no reason given"}`);
      } catch (e) {
        console.warn(`[gateway] ${f.name} settle failed: ${(e as Error).message}`);
      }
      const landed = await this.findSettlement(p);
      if (landed) return landed;
    }
    return null;
  }

  /**
   * The transaction in the last 15 minutes that made this payment, if any. A used nonce alone proves nothing:
   * the payer can sign the same nonce again for a transfer to someone else. Both tokens emit AuthorizationUsed
   * and then, as the very next log, the transfer it authorized, so that one must be ours.
   */
  async findSettlement(p: Payment): Promise<Hex | null> {
    try {
      const latest = await this.client.getBlockNumber();
      const logs = await this.client.getLogs({
        address: p.asset.address, event: eip3009Abi[2], args: { authorizer: p.payer, nonce: p.nonce }, fromBlock: latest > 900n ? latest - 900n : 0n, toBlock: latest,
      });
      const used = logs[0];
      if (!used) return null;
      const receipt = await this.client.getTransactionReceipt({ hash: used.transactionHash });
      if (receipt.status !== "success") return null;
      const paid = parseEventLogs({ abi: transferAbi, logs: receipt.logs }).some((l) =>
        l.logIndex === used.logIndex + 1 && isAddressEqual(l.address, p.asset.address)
        && isAddressEqual(l.args.from, p.payer) && isAddressEqual(l.args.to, p.authorization.to) && l.args.value === p.amount);
      return paid ? used.transactionHash : null;
    } catch {
      return null;
    }
  }
}

export class FacilitatorsDown extends Error {
  constructor() { super("No payment facilitator is reachable. You were not charged."); }
}
