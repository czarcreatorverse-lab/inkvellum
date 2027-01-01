import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { explorerTx } from "@inkvellum/config";
import { parseUnits } from "viem";
import { z } from "zod";
import type { ChatParams, InkVellumClient } from "./client";

const chatShape = {
  model: z.string().describe("Model ID from list_models, for example deepseek-v4.1-flash"),
  messages: z.array(z.looseObject({ role: z.enum(["system", "developer", "user", "assistant", "tool"]), content: z.string().nullish() })).min(1).describe("OpenAI-style messages"),
  max_tokens: z.number().int().positive().optional().describe("Caps thinking and answer together, and sets the price. Defaults to 1024. Most models think first, so a low cap can leave no answer"),
  reasoning_effort: z.enum(["none", "low", "medium", "high", "xhigh", "max"]).optional().describe("How much the model thinks before answering. Use low for simple questions. Models differ in the levels they accept, and many refuse none"),
  temperature: z.number().min(0).max(2).optional(),
  tools: z.array(z.looseObject({})).optional().describe("OpenAI-style function tools"),
  tool_choice: z.union([z.string(), z.looseObject({})]).optional(),
};

/** A model that runs out of tokens is still paid for, so say what to change. */
function cutShort(choice?: { message?: { content?: unknown; tool_calls?: unknown[] }; finish_reason?: string }): string | undefined {
  if (choice?.finish_reason !== "length") return undefined;
  const empty = !choice.message?.content && !choice.message?.tool_calls?.length;
  return `${empty ? "There is no answer: the model used all of max_tokens first, most likely on thinking" : "The answer was cut off at max_tokens, which also covers the model's thinking"}. Raise max_tokens, or lower reasoning_effort.`;
}

async function reply(run: () => Promise<unknown>) {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(await run(), null, 2) }] };
  } catch (e) {
    return { isError: true, content: [{ type: "text" as const, text: (e as Error).message }] };
  }
}

export function createServer(client: InkVellumClient, version: string): McpServer {
  const server = new McpServer({ name: "inkvellum", version });
  const free = { readOnlyHint: true, openWorldHint: true };

  server.registerTool("list_models", { description: "List available models with prices per 1M tokens.", annotations: free }, () =>
    reply(async () => (await client.listModels()).data.filter((m) => m.available).map((m) => ({
      id: m.id, tier: m.tier, context: m.context_length, usd_per_1m_input: m.pricing.wholesale.input, usd_per_1m_output: m.pricing.wholesale.output, spread_bps: m.pricing.default_spread_bps,
    }))));

  server.registerTool("estimate_cost", { description: "Get the most a chat_completion could cost. Free.", inputSchema: chatShape, annotations: free }, (args) =>
    reply(() => client.estimate(args as ChatParams)));

  server.registerTool("chat_completion", {
    description: "Run a model and pay for it from the agent's prepaid balance or wallet on Ink. Spends real money, within the configured limits. The price is the quote for max_tokens, which has to cover the model's thinking as well as its answer.",
    inputSchema: chatShape, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, (args) => reply(async () => {
    const { response, receipt, receiptCheck } = await client.chat(args as ChatParams);
    const choice = (response.choices as NonNullable<Parameters<typeof cutShort>[0]>[])[0];
    const problem = cutShort(choice);
    return {
      message: choice?.message, finish_reason: choice?.finish_reason, ...(problem ? { answer_problem: problem } : {}), charged_usd: receipt.pricing.charged_usdc, tokens: receipt.tokens,
      receipt_id: receipt.receipt_id, receipt_valid: receiptCheck.valid, ...(receiptCheck.valid ? {} : { receipt_problem: receiptCheck.reason }), tx: receipt.tx_hash && explorerTx(receipt.tx_hash),
    };
  }));

  server.registerTool("verify_receipt", {
    description: "Check an inkVellum receipt's signature. Accepts a receipt ID or the receipt JSON.", inputSchema: { receipt: z.string() }, annotations: free,
  }, ({ receipt }) => reply(() => client.verify(receipt)));

  server.registerTool("check_spend_limits", { description: "Show spend limits and what is left for the last 24 hours.", annotations: { readOnlyHint: true, openWorldHint: false } }, () =>
    reply(async () => ({ wallet: client.address ?? null, ...client.guardrails.status() })));

  const spends = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };
  const amount = z.string().regex(/^\d+(\.\d{1,6})?$/).describe('US dollars, for example "5"');
  const withLink = <T extends { tx: `0x${string}` }>(r: T) => ({ ...r, tx: explorerTx(r.tx) });

  server.registerTool("top_up_credits", {
    description: "Buy prepaid credit from the agent's wallet in one payment. Later calls then cost only the tokens they use. Spends real money, and counts toward the daily limit.",
    inputSchema: { amount_usd: amount }, annotations: spends,
  }, ({ amount_usd }) => reply(() => client.topUp(parseUnits(amount_usd, 6))));

  server.registerTool("check_credit_line", {
    description: "Show what the agent can borrow: its sponsor's Tydro delegation (allowance, health factor, borrow rate) and, once deployed, its inkVellum pool line with open loans and due dates. Also the prepaid balance and credit score.",
    annotations: free,
  }, () => reply(async () => {
    const [tydro, gateway] = await Promise.all([client.tydroStatus(), client.creditStatus()]);
    const { score, usdcBorrowApr, tydro_loans } = gateway;
    return {
      ...(tydro ? { tydro } : { tydro: "No sponsor set. Set TYDRO_DELEGATOR_ADDRESS to a wallet that approved this agent on Tydro." }), usdc_borrow_apr: usdcBorrowApr, tydro_loans,
      inkvellum_pool: gateway.mode === "inkvellum-pool"
        ? { pool: gateway.pool, line: gateway.line, available_credit_usd: gateway.available_credit_usd, open_loans: gateway.open_loans, next_due_at: gateway.next_due_at, progress: gateway.progress }
        : "Not live yet: it opens after its audit.",
      inference_balance_usd: gateway.inference_balance_usd, score: score.total,
    };
  }));

  server.registerTool("get_credit_score", {
    description: "Get an agent's inkVellum Credit Score (0-1000) with the reason for every point. Defaults to this agent.",
    inputSchema: { address: z.string().optional() }, annotations: free,
  }, ({ address }) => reply(async () => { const c = await client.creditStatus(address); return { agent: c.agent, ...c.score }; }));

  server.registerTool("borrow_for_inference", {
    description: "Borrow USDC to pay for inference. This creates a real debt. On the Tydro rail the USDC arrives in the agent's wallet, the sponsor owes it at a variable rate, and the sponsor's allowance is used up: repaying does not refill it. On the inkVellum pool rail it becomes prepaid credit, not cash, with a fee of 1% per 30 days owed in full, and being more than 3 days late forfeits the backing. Needs a little ETH on Ink.",
    inputSchema: { amount_usd: amount, term_days: z.union([z.literal(7), z.literal(14), z.literal(30)]).optional().describe("inkVellum pool only: days until repayment is due. Defaults to 7") }, annotations: spends,
  }, ({ amount_usd, term_days }) => reply(async () => withLink(await client.borrow(parseUnits(amount_usd, 6), term_days))));

  server.registerTool("repay_loan", {
    description: "Repay in USDC from the agent's wallet. On the Tydro rail this pays down the sponsor's debt, by amount_usd or else by what this agent borrowed and has not repaid. Anything beyond that counts toward the daily spending limit. On the inkVellum pool rail it repays one of the agent's own loans whole, the oldest unless loan_id is given. A loan counts most toward the credit score if it was held at least 7 days.",
    inputSchema: { amount_usd: amount.optional().describe("Tydro only"), loan_id: z.number().int().positive().optional().describe("inkVellum pool only") }, annotations: spends,
  }, ({ amount_usd, loan_id }) => reply(async () => withLink(await client.repay({ loanId: loan_id, amount: amount_usd === undefined ? undefined : parseUnits(amount_usd, 6) }))));

  server.registerTool("upgrade_credit_line", { description: "Raise a $5 starter line to $25 once the agent qualifies.", annotations: spends }, () => reply(async () => withLink(await client.upgradeCreditLine())));

  return server;
}
