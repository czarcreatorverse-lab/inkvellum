import { estimateTokens, type ModelSpec } from "@vellum-ink/config";
import { z } from "zod";

const textPart = z.object({ type: z.literal("text"), text: z.string() });
const content = z.union([z.string(), z.array(textPart)], { error: "only text content is supported" });
const toolCall = z.object({ id: z.string(), type: z.literal("function"), function: z.object({ name: z.string(), arguments: z.string() }) });

const message = z.discriminatedUnion("role", [
  z.object({ role: z.literal("system"), content, name: z.string().optional() }),
  z.object({ role: z.literal("developer"), content, name: z.string().optional() }),
  z.object({ role: z.literal("user"), content, name: z.string().optional() }),
  z.object({ role: z.literal("assistant"), content: content.nullish(), name: z.string().optional(), tool_calls: z.array(toolCall).optional() }),
  z.object({ role: z.literal("tool"), content, tool_call_id: z.string() }),
]);

/**
 * An allowlist: anything else is dropped rather than forwarded, because some
 * provider extensions (web search, plugins, model lists) cost money the quote cannot see.
 */
export const chatRequest = z.object({
  model: z.string(),
  messages: z.array(message).min(1),
  max_tokens: z.number().int().positive().optional(),
  max_completion_tokens: z.number().int().positive().optional(),
  stream: z.boolean().optional(),
  stream_options: z.object({ include_usage: z.boolean().optional() }).nullish(),
  temperature: z.number().min(0).max(2).nullish(),
  top_p: z.number().min(0).max(1).nullish(),
  stop: z.union([z.string(), z.array(z.string()).max(4)]).nullish(),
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
  reasoning_effort: z.string().optional(),
});
export type ChatRequest = z.output<typeof chatRequest>;

const DEFAULT_MAX_TOKENS = 1_024;

/** Upper bound on what this call can consume; the quote is priced from it. */
export function boundUsage(req: ChatRequest, model: ModelSpec): { prompt: number; completion: number } {
  const overhead = 16 + req.messages.length * 8;
  const extras = [req.tools, req.tool_choice, req.response_format].filter(Boolean);
  const text = req.messages.map((m) => {
    const body = typeof m.content === "string" ? m.content : (m.content ?? []).map((p) => p.text).join("\n");
    return m.role === "assistant" && m.tool_calls ? body + JSON.stringify(m.tool_calls) : body;
  });
  const prompt = overhead + estimateTokens(text.join("\n")) + (extras.length ? 300 + estimateTokens(JSON.stringify(extras)) : 0);
  const completion = Math.min(req.max_completion_tokens ?? req.max_tokens ?? DEFAULT_MAX_TOKENS, model.maxOutputTokens);
  return { prompt, completion };
}
