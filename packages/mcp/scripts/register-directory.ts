/**
 * Lists the gateway in INKgentic's onchain Directory.
 * Prints what it would do by default; add --send to submit. The wallet needs a little ETH on Ink.
 *
 *   pnpm --filter @vellum-ink/mcp register [--send]
 */
import { BRAND, explorerTx, ink, INKGENTIC_DIRECTORY, inkgenticDirectoryAbi } from "@vellum-ink/config";
import { createPublicClient, createWalletClient, formatEther, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const key = process.env.DIRECTORY_PRIVATE_KEY;
const gateway = process.env.GATEWAY_PUBLIC_URL;
if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("Set DIRECTORY_PRIVATE_KEY to the wallet that should own the listing");
if (!gateway?.startsWith("https://")) throw new Error("Set GATEWAY_PUBLIC_URL to the public https:// address of the gateway");

const url = `${gateway.replace(/\/$/, "")}/.well-known/x402.json`;
if (Buffer.byteLength(url) > 200) throw new Error("The Directory accepts URLs up to 200 bytes");

const account = privateKeyToAccount(key as Hex);
const rpc = http(process.env.INK_RPC_URL?.split(",")[0]);
const client = createPublicClient({ chain: ink, transport: rpc });

const [current] = await client.readContract({ address: INKGENTIC_DIRECTORY, abi: inkgenticDirectoryAbi, functionName: "entryOf", args: [account.address] });
console.log(current.name ? `Current entry: ${current.name} -> ${current.url}` : "No entry yet");

// Encryption keys are optional in the Directory; an empty value keeps any already stored.
const { request } = await client.simulateContract({ account, address: INKGENTIC_DIRECTORY, abi: inkgenticDirectoryAbi, functionName: "register", args: [BRAND.name, url, "0x"] });
console.log(`Will register: ${BRAND.name} -> ${url}\nFrom ${account.address}, balance ${formatEther(await client.getBalance({ address: account.address }))} ETH`);

if (process.argv.includes("--send")) {
  const hash = await createWalletClient({ account, chain: ink, transport: rpc }).writeContract(request);
  const { status } = await client.waitForTransactionReceipt({ hash });
  console.log(`${status}: ${explorerTx(hash)}`);
  if (status !== "success") process.exitCode = 1;
} else {
  console.log("Dry run. Add --send to submit.");
}
