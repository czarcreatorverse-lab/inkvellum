import { ink, PAYMENT_ASSETS, TRANSFER_WITH_AUTHORIZATION_TYPES } from "@vellum-ink/config";
import type { PaymentRequired } from "@x402/core/types";
import { encodeAbiParameters, encodeEventTopics, getAddress, parseAbi, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { vi } from "vitest";
import { createApp } from "../src/app";
import { Catalog } from "../src/catalog";
import type { InkClient } from "../src/chain";
import { loadEnv } from "../src/env";
import type { Facilitator } from "../src/payments";
import { openStore } from "../src/store";

export const PAY_TO = getAddress("0x1111111111111111111111111111111111111111");
export const VLM = getAddress("0x2222222222222222222222222222222222222222");
export const TX: Hex = `0x${"cd".repeat(32)}`;

export const answer = (text = "hi", usage: object | null = { prompt_tokens: 12, completion_tokens: 5 }) =>
  Response.json({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }], ...(usage ? { usage } : {}) });

export const sse = (...events: (object | string)[]) =>
  new Response(events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });

export async function setup(overrides: Record<string, string> = {}) {
  const env = loadEnv({ ROUTER_SIGNING_KEY: generatePrivateKey(), PAY_TO_ADDRESS: PAY_TO, OPENROUTER_API_KEY: "k1,k2", VLM_TOKEN_ADDRESS: VLM, DATABASE_URL: ":memory:", ...overrides });
  const store = await openStore(env.DATABASE_URL);
  const balances = { vlm: 0n, stable: 10n ** 12n };
  const client = {
    readContract: vi.fn(async ({ address }: { address: string }) => (address === VLM ? balances.vlm : balances.stable)),
    getBlockNumber: vi.fn(async () => 1_000n),
    getLogs: vi.fn(async (_filter?: unknown) => [] as unknown[]),
    getBlock: vi.fn(async ({ blockNumber }: { blockNumber: bigint }) => ({ timestamp: 1_800_000_000n + blockNumber })),
    getTransactionReceipt: vi.fn(async (): Promise<unknown> => ({ status: "success", logs: [] })),
  };
  const facilitator = {
    name: "fake",
    verify: vi.fn<Facilitator["verify"]>(async () => ({ isValid: true })),
    settle: vi.fn<Facilitator["settle"]>(async () => ({ success: true, transaction: TX, network: "eip155:57073" })),
  };
  const upstream = vi.fn<typeof fetch>(async () => answer());
  const catalog = new Catalog(env);
  const app = createApp({ env, store, catalog, client: client as unknown as InkClient, facilitators: [facilitator], fetcher: upstream });
  const post = (body: object | string, headers: Record<string, string> = {}) =>
    app.request("/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
  return { env, store, client, facilitator, upstream, catalog, app, post, balances };
}

/** Puts a payment on the fake chain: its signature is used, and the next log moves `value` to `to`. */
export function land(t: Pick<Awaited<ReturnType<typeof setup>>, "client">, header: string, over: { to?: Hex; value?: bigint } = {}) {
  const { accepted, payload: { authorization: a } } = JSON.parse(Buffer.from(header, "base64").toString());
  const abi = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
  t.client.getLogs.mockResolvedValue([{ transactionHash: TX, logIndex: 4 }]);
  t.client.getTransactionReceipt.mockResolvedValue({
    status: "success",
    logs: [{ address: accepted.asset, logIndex: 5, topics: encodeEventTopics({ abi, args: { from: a.from, to: over.to ?? a.to } }), data: encodeAbiParameters([{ type: "uint256" }], [over.value ?? BigInt(a.value)]) }],
  });
}

export const payer = privateKeyToAccount(generatePrivateKey());
export const chat = { model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hello" }], max_tokens: 50 };

export async function sign(quote: PaymentRequired, opts: { asset?: number; amount?: string; to?: Hex; seconds?: number; account?: typeof payer } = {}) {
  const account = opts.account ?? payer;
  const accepted = { ...quote.accepts[opts.asset ?? 0]!, ...(opts.amount ? { amount: opts.amount } : {}) };
  const asset = PAYMENT_ASSETS[opts.asset ?? 0]!;
  const authorization = {
    from: account.address, to: opts.to ?? (accepted.payTo as Hex), value: accepted.amount, validAfter: "0",
    validBefore: String(Math.floor(Date.now() / 1000) + (opts.seconds ?? 600)), nonce: generatePrivateKey(),
  };
  const signature = await account.signTypedData({
    domain: { ...asset.eip712, chainId: ink.id, verifyingContract: asset.address }, types: TRANSFER_WITH_AUTHORIZATION_TYPES, primaryType: "TransferWithAuthorization",
    message: { ...authorization, value: BigInt(authorization.value), validAfter: 0n, validBefore: BigInt(authorization.validBefore) },
  });
  return Buffer.from(JSON.stringify({ x402Version: 2, resource: quote.resource, accepted, payload: { signature, authorization } })).toString("base64");
}
