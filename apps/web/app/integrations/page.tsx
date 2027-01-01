import { explorerAddress, INK_CHAIN_ID, INK_EXPLORER_URL, INK_NETWORK, INK_RPC_URLS, INKGENTIC_DIRECTORY, PAYMENT_ASSETS, TYDRO_POOL, LEGACY_RECEIPT_HEADING, RECEIPT_HEADING } from "@inkvellum/config";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { PageHead } from "@/components/art";
import { Code, CopyButton } from "@/components/code";
import { InkVellumMark } from "@/components/InkVellumMark";
import { GATEWAY_URL } from "@/lib/site";
import { mcpConfig, OPENAI, SDK } from "@/lib/snippets";

export const metadata: Metadata = { title: "Integrate", description: "Chain parameters, x402 headers, SDK and MCP configuration for inkVellum." };

const CHAIN = JSON.stringify({ chainId: INK_CHAIN_ID, caip2: INK_NETWORK, name: "Ink", nativeCurrency: "ETH", rpcUrls: INK_RPC_URLS, explorer: INK_EXPLORER_URL }, null, 2);

const CHALLENGE = JSON.stringify({
  x402Version: 2,
  accepts: PAYMENT_ASSETS.map((a) => ({ scheme: "exact", network: INK_NETWORK, asset: a.address, amount: "<units, 6 decimals>", payTo: "<see /.well-known/x402.json>", maxTimeoutSeconds: 600, extra: { ...a.eip712, assetTransferMethod: "eip3009" } })),
}, null, 2);

const VAULT_ABI = `function deposit(uint256 assets, address receiver) returns (uint256)
function withdraw(uint256 assets, address receiver, address owner) returns (uint256)
function harvestYield(address user) returns (uint256 netCredit, uint256 protocolFee)
function pendingYield(address user) view returns (uint256)
event InferenceCreditFunded(address indexed user, uint256 netCreditUsdc, uint256 protocolFeeUsdc)`;

const TOKEN_ABI = `function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)
function authorizationState(address authorizer, bytes32 nonce) view returns (bool)`;

const SECTIONS = [["chain", "Chain"], ["openai", "OpenAI SDK"], ["mcp", "MCP clients"], ["headers", "x402 headers"], ["receipts", "Receipts"], ["discovery", "Discovery"], ["contracts", "Contracts"]] as const;

function Section({ id, children }: { id: (typeof SECTIONS)[number][0]; children: ReactNode }) {
  return (
    <section id={id} className="frame pad grid min-w-0 scroll-mt-4 gap-5">
      <h2>{SECTIONS.find(([key]) => key === id)![1]}</h2>
      {children}
    </section>
  );
}
const Row = ({ k, children }: { k: string; children: ReactNode }) => (
  <tr><th scope="row" className="w-24 sm:w-56">{k}</th><td className="font-mono text-sm break-all">{children}</td></tr>
);
const Copyable = ({ value, name }: { value: string; name: string }) => (
  <span className="flex items-center justify-between gap-3 py-0.5">{value}<CopyButton text={value} name={name} /></span>
);
const Address = ({ value }: { value: string }) => <a className="link" href={explorerAddress(value)}>{value}</a>;

export default function Integrations() {
  return (
    <div className="wrap">
      <PageHead title="Integrate" motif="integrate">
        <p>One OpenAI-compatible endpoint, paid with x402 v2 on Ink. Everything here is ready to copy.</p>
      </PageHead>
      <div className="mt-3 grid gap-3 lg:grid-cols-[13rem_minmax(0,1fr)]">
        <nav aria-label="On this page" className="min-w-0 [scrollbar-width:none] max-lg:overflow-x-auto">
          <ul className="flex gap-2 lg:sticky lg:top-4 lg:grid">{SECTIONS.map(([id, label]) => <li key={id}><a className="pill w-full lg:justify-start" href={`#${id}`}>{label}</a></li>)}</ul>
        </nav>
        <div className="grid min-w-0 gap-3">
          <Section id="chain">
            <Code label="Ink Mainnet">{CHAIN}</Code>
            <table className="data"><tbody>
              <Row k="Gateway"><Copyable value={GATEWAY_URL} name="gateway address" /></Row>
              <Row k="Network">Ink Mainnet</Row>
              <Row k="Chain ID"><Copyable value={String(INK_CHAIN_ID)} name="chain ID" /></Row>
              <Row k="CAIP-2">{INK_NETWORK}</Row>
              <Row k="RPC">{INK_RPC_URLS.map((u) => <Copyable key={u} value={u} name={`RPC address ${u}`} />)}</Row>
              <Row k="Explorer"><a className="link" href={INK_EXPLORER_URL}>{INK_EXPLORER_URL}</a></Row>
            </tbody></table>
          </Section>

          <Section id="openai">
            <p>Keep your existing OpenAI code and swap the transport. The wrapper answers the 402, signs, and retries.</p>
            <Code label="Install">npm install openai @x402/core @x402/evm @x402/fetch viem</Code>
            <Code label="TypeScript">{OPENAI}</Code>
            <p>The payer needs USDC on Ink and no ETH. The price is the quote for your <code className="font-mono text-sm">max_tokens</code>, which covers the model’s thinking as well as its answer. Very small calls cost the gateway’s minimum, shown with the prices on the home page.</p>
          </Section>

          <Section id="mcp">
            <p>Works with Cursor, Claude Code and any other MCP client. Use a wallet that holds only what the agent may spend.</p>
            <Code label="Cursor: .cursor/mcp.json">{mcpConfig()}</Code>
            <Code label="Claude Code: .mcp.json">{mcpConfig({ type: "stdio" })}</Code>
            <Code label="The same client from TypeScript">{SDK}</Code>
            <p>The server refuses quotes above the per-call cap, spending above the daily cap, and the 9th identical call within 10 minutes.</p>
          </Section>

          <Section id="headers">
            <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Headers"><table className="data min-w-[36rem]">
              <thead><tr><th scope="col">Header</th><th scope="col">Sent by</th><th scope="col">Contents</th></tr></thead>
              <tbody>
                {[
                  ["PAYMENT-REQUIRED", "Gateway, on 402", "Base64 challenge, same as the body"],
                  ["PAYMENT-SIGNATURE", "Client", "Base64 signed payment. X-PAYMENT also works"],
                  ["PAYMENT-RESPONSE", "Gateway, on 200", "Base64 settlement with transaction hash"],
                  ["X-Payer-Address", "Client, optional", "Lets the quote include the $VLM holder rate"],
                  ["X-Inference-Receipt", "Gateway, on 200", "Signed receipt JSON"],
                  ["X-Receipt-Id", "Gateway, on 200", "ID for GET /v1/receipts/:id"],
                ].map(([h, by, what]) => <tr key={h}><td className="font-mono text-sm whitespace-nowrap">{h}</td><td>{by}</td><td>{what}</td></tr>)}
              </tbody>
            </table></div>
            <Code label="402 challenge">{CHALLENGE}</Code>
            <p>Streaming responses carry <code className="font-mono text-sm">X-Receipt-Id</code> at the start. The settlement and receipt follow as SSE comments just before <code className="font-mono text-sm">[DONE]</code>.</p>
          </Section>

          <Section id="receipts">
            <p className="flex items-center gap-2 text-sm font-semibold"><InkVellumMark size={18} />Issued by inkVellum</p>
            <p>
              A receipt is signed with secp256k1 as an EIP-191 message: the line <code className="font-mono text-sm">{RECEIPT_HEADING}</code>, a newline, then the receipt without its signature as JSON with sorted keys and no spaces.
              Receipts from before the project was renamed start with <code className="font-mono text-sm">{LEGACY_RECEIPT_HEADING}</code> instead.
              Recover the address and compare it with <code className="font-mono text-sm">receiptSigner</code> from the discovery document.
            </p>
            <p><code className="font-mono text-sm">metered_usdc</code> is the cost of the tokens used. <code className="font-mono text-sm">charged_usdc</code> is the signed quote that settled, and can be higher because exact payments are fixed before the call runs.</p>
          </Section>

          <Section id="discovery">
            <p>For x402-list, Agent402, the INKgentic Directory and other indexers. None of these need a payment.</p>
            <table className="data"><tbody>
              <Row k="Service metadata"><a className="link" href={`${GATEWAY_URL}/.well-known/x402.json`}>/.well-known/x402.json</a></Row>
              <Row k="Models and prices"><a className="link" href={`${GATEWAY_URL}/v1/models`}>/v1/models</a></Row>
              <Row k="Statistics"><a className="link" href={`${GATEWAY_URL}/v1/stats`}>/v1/stats</a></Row>
              <Row k="Health"><a className="link" href={`${GATEWAY_URL}/health`}>/health</a></Row>
            </tbody></table>
          </Section>

          <Section id="contracts">
            <table className="data"><tbody>
              {PAYMENT_ASSETS.map((a) => <Row key={a.symbol} k={a.symbol}><Address value={a.address} /></Row>)}
              <Row k="Tydro Pool"><Address value={TYDRO_POOL} /></Row>
              <Row k="INKgentic Directory"><Address value={INKGENTIC_DIRECTORY} /></Row>
            </tbody></table>
            <Code label="Payment functions on both stablecoins">{TOKEN_ABI}</Code>
            <Code label="Yield vault, v1.5. Not deployed">{VAULT_ABI}</Code>
          </Section>
        </div>
      </div>
    </div>
  );
}
