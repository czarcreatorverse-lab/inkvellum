/**
 * Borrows and repays through the real MCP client on a local copy of Ink, so no real money moves:
 *   anvil --fork-url https://rpc-qnd.inkonchain.com --port 8599 --block-time 1
 *   pnpm --filter @vellum-ink/mcp check:tydro
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { erc20Abi, ink, TYDRO_POOL, TYDRO_VARIABLE_DEBT_USDC, USDC, variableDebtAbi } from "@inkvellum/config";
import { createTestClient, http, parseAbi, parseEther, publicActions, walletActions, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { clientFromEnv } from "../src/env";
import { OnchainTydroLine } from "../src/tydro";

const rpc = "http://127.0.0.1:8599";
const chain = createTestClient({ chain: ink, mode: "anvil", transport: http(rpc, { timeout: 60_000 }) }).extend(publicActions).extend(walletActions);
const KBTC: Address = "0x73E0C0d45E048D25Fc26Fa3159b0aA04BfA4Db98";
const KBTC_AMOUNT = 1_000_000n; // 0.01 BTC
const abi = parseAbi(["function supply(address,uint256,address,uint16)", "function transfer(address,uint256) returns (bool)", "function getReserveData(address) view returns (uint256[15])"]);

for (let i = 0; ; i++) {
  try { await chain.getBlockNumber(); break; } catch (e) { if (i > 40) throw e; await new Promise((r) => setTimeout(r, 1_000)); }
}
const mined = async (hash: Promise<Hex>) => assert.equal((await chain.waitForTransactionReceipt({ hash: await hash })).status, "success");
const holder = `0x${(await chain.readContract({ address: TYDRO_POOL, abi, functionName: "getReserveData", args: [KBTC] }))[8]!.toString(16).padStart(40, "0")}` as Address;
const key = generatePrivateKey();
const [sponsor, agent] = [privateKeyToAccount(generatePrivateKey()), privateKeyToAccount(key)];
for (const address of [holder, sponsor.address, agent.address]) await chain.setBalance({ address, value: parseEther("1") });
await chain.impersonateAccount({ address: holder });
await mined(chain.writeContract({ account: holder, address: KBTC, abi, functionName: "transfer", args: [sponsor.address, KBTC_AMOUNT] }));
await mined(chain.writeContract({ account: sponsor, address: KBTC, abi: erc20Abi, functionName: "approve", args: [TYDRO_POOL, KBTC_AMOUNT] }));
await mined(chain.writeContract({ account: sponsor, address: TYDRO_POOL, abi, functionName: "supply", args: [KBTC, KBTC_AMOUNT, sponsor.address, 0] }));

const delegate = (usd: bigint) => mined(chain.writeContract({ account: sponsor, address: TYDRO_VARIABLE_DEBT_USDC, abi: variableDebtAbi, functionName: "approveDelegation", args: [agent.address, usd * 1_000_000n] }));
const usdc = () => chain.readContract({ address: USDC.address, abi: erc20Abi, functionName: "balanceOf", args: [agent.address] });
const client = clientFromEnv({
  AGENT_PRIVATE_KEY: key, TYDRO_DELEGATOR_ADDRESS: sponsor.address, INK_RPC_URL: rpc, MAX_BORROW_USD: "100000", MAX_USD_PER_DAY: "100000",
  INKVELLUM_LEDGER_PATH: join(mkdtempSync(join(tmpdir(), "inkvellum-")), "ledger.json"),
});
const raw = new OnchainTydroLine(sponsor.address, agent, [rpc]);
const refusal = async (what: string, run: () => Promise<unknown>) => {
  const e = await run().then(() => assert.fail(`${what}: should have been refused`), (x: Error) => x);
  console.log(`refused, ${what}: [${e.constructor.name}] ${e.message}`);
};

console.log("sponsor", await client.tydroStatus());
await refusal("no approval", () => client.borrow(10_000_000n));
await refusal("no approval, by Tydro itself", () => raw.borrow(10_000_000n));
await delegate(50n);
console.log("borrowed", await client.borrow(10_000_000n));
assert.equal(await usdc(), 10_000_000n);
assert.equal(await chain.readContract({ address: TYDRO_VARIABLE_DEBT_USDC, abi: variableDebtAbi, functionName: "balanceOf", args: [agent.address] }), 0n);
await refusal("more than the allowance left", () => client.borrow(41_000_000n));
console.log("repaid", await client.repay({ amount: 4_000_000n }));
console.log("repaid", await client.repay());
assert.equal(await usdc(), 0n);
const after = (await client.tydroStatus())!;
assert.ok(Math.abs(Number(after.borrowAllowanceUsd) - 40) < 0.001); // repaying did not refill it
console.log("after", after);
await delegate(5n);
await client.borrow(5_000_000n); // an allowance can be used in full
assert.equal(await usdc(), 5_000_000n);
await delegate(100_000n);
await refusal("health factor", () => client.borrow(BigInt(Math.floor(Number(after.availableBorrowsUsd) * 0.9)) * 1_000_000n));
await refusal("more than the collateral, by Tydro itself", () => raw.borrow(50_000_000_000n));
console.log("All good.");
