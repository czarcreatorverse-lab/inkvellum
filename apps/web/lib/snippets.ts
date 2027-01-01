import { INK_NETWORK } from "@inkvellum/config";
import { GATEWAY_URL } from "./site";

export const OPENAI = `import OpenAI from "openai";
import { x402Client } from "@x402/core/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";

const account = privateKeyToAccount(process.env.AGENT_PRIVATE_KEY as \`0x\${string}\`);
const payer = new x402Client().register("${INK_NETWORK}", new ExactEvmScheme(account));

const openai = new OpenAI({
  baseURL: "${GATEWAY_URL}/v1",
  apiKey: "unused", // the payment is the credential
  fetch: wrapFetchWithPayment(fetch, payer),
});

const answer = await openai.chat.completions.create({
  model: "claude-sonnet-5.6",
  messages: [{ role: "user", content: "Hello" }],
  max_tokens: 1000, // covers thinking too
});`;

export const mcpConfig = (extra = {}, env = {}) => JSON.stringify({ mcpServers: { "inkvellum": { ...extra, command: "npx", args: ["-y", "@vellum-ink/mcp"], env: { INKVELLUM_GATEWAY_URL: GATEWAY_URL, AGENT_PRIVATE_KEY: "0x...", MAX_USD_PER_CALL: "0.25", MAX_USD_PER_DAY: "5", ...env } } } }, null, 2);

export const SDK = `import { clientFromEnv } from "@vellum-ink/mcp";

const inkVellum = clientFromEnv(); // reads AGENT_PRIVATE_KEY and INKVELLUM_GATEWAY_URL=${GATEWAY_URL}
const { response, receipt } = await inkVellum.chat({
  model: "deepseek-v4.1-flash",
  messages: [{ role: "user", content: "Hello" }],
});`;

/** Free: without a payment, the gateway answers 402 with a quote. */
export const CURL = `curl -i ${GATEWAY_URL}/v1/chat/completions \\
  -H "Content-Type: application/json" \\
  -d '{"model":"deepseek-v4.1-flash","messages":[{"role":"user","content":"Hello"}]}'`;
