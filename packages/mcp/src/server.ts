import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { explorerTx } from "@vellum-ink/config";
import { parseUnits } from "viem";
import { z } from "zod";
import type { ChatParams, VellumClient } from "./client";

const chatShape = {
  model: z.string().describe("Model ID from list_models, for example deepseek-v4.1-flash"),
  messages: z.array(z.looseObject({ role: z.enum(["system", "developer", "user", "assistant", "tool"]), content: z.string().nullish() })).min(1).describe("OpenAI-style messages"),
  max_tokens: z.number().int().positive().optional().describe("Caps the answer and the price. Defaults to 1024"),
  temperature: z.number().min(0).max(2).optional(),
  tools: z.array(z.looseObject({})).optional().describe("OpenAI-style function tools"),
  tool_choice: z.union([z.string(), z.looseObject({})]).optional(),
};

async function reply(run: () => Promise<unknown>) {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(await run(), null, 2) }] };
  } catch (e) {
    return { isError: true, content: [{ type: "text" as const, text: (e as Error).message }] };
  }
}

export function createServer(client: VellumClient, version: string): McpServer {
  const server = new McpServer({ name: "vellum-ink", version });
  const free = { readOnlyHint: true, openWorldHint: true };

  server.registerTool("list_models", { description: "List available models with prices per 1M tokens.", annotations: free }, () =>
    reply(async () => (await client.listModels()).data.filter((m) => m.available).map((m) => ({
      id: m.id, tier: m.tier, context: m.context_length, usd_per_1m_input: m.pricing.wholesale.input, usd_per_1m_output: m.pricing.wholesale.output, spread_bps: m.pricing.default_spread_bps,
    }))));

  server.registerTool("estimate_cost", { description: "Get the most a chat_completion could cost. Free.", inputSchema: chatShape, annotations: free }, (args) =>
    reply(() => client.estimate(args as ChatParams)));

  server.registerTool("chat_completion", {
    description: "Run a model and pay for it from the agent's prepaid balance or wallet on Ink. Spends real money, within the configured limits. The price is the quote for max_tokens, so keep max_tokens tight.",
    inputSchema: chatShape, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, (args) => reply(async () => {
    const { response, receipt, receiptCheck } = await client.chat(args as ChatParams);
    const choice = (response.choices as { message?: unknown; finish_reason?: string }[])[0];
    return {
      message: choice?.message, finish_reason: choice?.finish_reason, charged_usd: receipt.pricing.charged_usdc, tokens: receipt.tokens,
      receipt_id: receipt.receipt_id, receipt_valid: receiptCheck.valid, tx: receipt.tx_hash && explorerTx(receipt.tx_hash),
    };
  }));

  server.registerTool("verify_receipt", {
    description: "Check a Vellum Ink receipt's signature. Accepts a receipt ID or the receipt JSON.", inputSchema: { receipt: z.string() }, annotations: free,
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

  server.registerTool("check_credit_line", { description: "Show the agent's credit line, open loans, due dates, prepaid balance and progress to a higher limit.", annotations: free }, () =>
    reply(async () => { const { score, history: _history, ...rest } = await client.creditStatus(); return { ...rest, score: score.total }; }));

  server.registerTool("get_credit_score", {
    description: "Get an agent's Vellum Credit Score (0-1000) with the reason for every point. Defaults to this agent.",
    inputSchema: { address: z.string().optional() }, annotations: free,
  }, ({ address }) => reply(async () => { const c = await client.creditStatus(address); return { agent: c.agent, ...c.score }; }));

  server.registerTool("borrow_for_inference", {
    description: "Borrow USDC against the agent's credit line. It becomes prepaid inference credit, not cash. This creates a real debt: the fee is 1% per 30 days, owed in full even if repaid early, and missing the due date by more than 3 days forfeits the backing. Needs a little ETH on Ink.",
    inputSchema: { amount_usd: amount, term_days: z.union([z.literal(7), z.literal(14), z.literal(30)]).describe("Days until repayment is due") }, annotations: spends,
  }, ({ amount_usd, term_days }) => reply(async () => withLink(await client.borrow(parseUnits(amount_usd, 6), term_days))));

  server.registerTool("repay_loan", {
    description: "Repay one of the agent's own loans in full from its wallet, in USDC. Repays the oldest if no loan_id is given. A loan counts toward a higher limit only if it was held at least 7 days.",
    inputSchema: { loan_id: z.number().int().positive().optional() }, annotations: spends,
  }, ({ loan_id }) => reply(async () => withLink(await client.repay(loan_id))));

  server.registerTool("upgrade_credit_line", { description: "Raise a $5 starter line to $25 once the agent qualifies.", annotations: spends }, () => reply(async () => withLink(await client.upgradeCreditLine())));

  return server;
}
