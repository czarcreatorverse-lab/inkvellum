import { estimateTokens, type ModelSpec } from "@inkvellum/config";
import { z } from "zod";

/** Labels have no use for more, and every character sent on has to be paid for. */
const label = z.string().max(256);
const textPart = z.object({ type: z.literal("text"), text: z.string() });
const content = z.union([z.string(), z.array(textPart)], { error: "only text content is supported" });
const toolCall = z.object({ id: label, type: z.literal("function"), function: z.object({ name: label, arguments: z.string() }) });

const message = z.discriminatedUnion("role", [
  z.object({ role: z.literal("system"), content, name: label.optional() }),
  z.object({ role: z.literal("developer"), content, name: label.optional() }),
  z.object({ role: z.literal("user"), content, name: label.optional() }),
  z.object({ role: z.literal("assistant"), content: content.nullish(), name: label.optional(), tool_calls: z.array(toolCall).nullish().transform((v) => v ?? undefined) }),
  z.object({ role: z.literal("tool"), content, tool_call_id: label }),
]);

/** Clients often send null for a setting they leave out, so it means the same here. */
const withoutNulls = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null)) : v);

/**
 * An allowlist: anything else is dropped rather than forwarded, because some
 * provider extensions (web search, plugins, model lists) cost money the quote cannot see.
 */
export const chatRequest = z.preprocess(withoutNulls, z.object({
  model: z.string(),
  messages: z.array(message).min(1),
  max_tokens: z.number().int().positive().optional(),
  max_completion_tokens: z.number().int().positive().optional(),
  stream: z.boolean().optional(),
  stream_options: z.object({ include_usage: z.boolean().optional() }).nullish(),
  temperature: z.number().min(0).max(2).nullish(),
  top_p: z.number().min(0).max(1).nullish(),
  stop: z.union([label, z.array(label).max(4)]).nullish(),
  seed: z.number().int().nullish(),
  presence_penalty: z.number().min(-2).max(2).nullish(),
  frequency_penalty: z.number().min(-2).max(2).nullish(),
  n: z.literal(1, { error: "only n=1 is supported" }).optional(),
  tools: z.array(z.object({
    type: z.literal("function"),
    function: z.object({ name: z.string(), description: z.string().optional(), parameters: z.record(z.string(), z.unknown()).optional(), strict: z.boolean().nullish() }),
  })).optional(),
  tool_choice: z.union([z.enum(["none", "auto", "required"]), z.object({ type: z.literal("function"), function: z.object({ name: z.string() }) })]).optional(),
  parallel_tool_calls: z.boolean().optional(),
  response_format: z.record(z.string(), z.unknown()).optional(),
  reasoning_effort: label.optional(),
}));
export type ChatRequest = z.output<typeof chatRequest>;

const DEFAULT_MAX_TOKENS = 1_024;

/** Upper bound on what this call can consume; the quote is priced from it. */
export function boundUsage(req: ChatRequest, model: ModelSpec): { prompt: number; completion: number } {
  const overhead = 16 + req.messages.length * 8;
  const extras = [req.tools, req.tool_choice, req.response_format].filter(Boolean);
  const text = req.messages.map((m) => {
    const body = typeof m.content === "string" ? m.content : (m.content ?? []).map((p) => p.text).join("\n");
    const named = m.role === "tool" ? m.tool_call_id : (m.name ?? "");
    return [named, body, m.role === "assistant" && m.tool_calls ? JSON.stringify(m.tool_calls) : ""].filter(Boolean).join("\n");
  });
  const prompt = overhead + estimateTokens(text.join("\n")) + (extras.length ? 300 + estimateTokens(JSON.stringify(extras)) : 0);
  const completion = Math.min(req.max_completion_tokens ?? req.max_tokens ?? DEFAULT_MAX_TOKENS, model.maxOutputTokens);
  return { prompt, completion };
}
