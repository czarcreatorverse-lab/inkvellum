import "server-only";
import {
  ink, INK_RPC_URLS, PAYMENT_ASSETS, rankSpenders, REWARDS_EXCLUDED, REWARDS_PAY_TO, REWARDS_PRIZES, REWARDS_START, REWARDS_START_ISO, USDC,
  type RewardEntry, type RewardsResponse, type RewardTransfer,
} from "@inkvellum/config";
import { unstable_cache } from "next/cache";
import { createPublicClient, erc20Abi, fallback, getAddress, http, isAddress, isAddressEqual, parseAbiItem, type Address } from "viem";

/** Ink's public node refuses larger ranges. */
const CHUNK = 1_000;
/** Finished spans, about five hours each, are kept in Next's data cache, so a fresh server need not read the whole history again. */
const SPAN = 20 * CHUNK;
/** A range this far below the newest block can no longer change. */
const SETTLED = 300;
const PARALLEL = 4;
/** The node blocks an address that sends more than about ten requests a second. */
const REQUEST_GAP_MS = 125;
const TTL_MS = 60_000;
/** Even ?refresh=1 reads Ink at most this often, so nobody can use it to flood the node. */
const MIN_GAP_MS = 5_000;
const MAX_ENTRIES = 100;

const transferEvent = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
let nextSlot = 0;
const paced: typeof fetch = async (input, init) => {
  const now = Date.now();
  const slot = (nextSlot = Math.max(now, nextSlot + REQUEST_GAP_MS));
  if (slot > now) await new Promise((r) => setTimeout(r, slot - now));
  return fetch(input, init);
};
const client = createPublicClient({
  chain: ink, batch: { multicall: true }, transport: fallback(INK_RPC_URLS.map((u) => http(u, { timeout: 15_000, fetchFn: paced })), { retryCount: 5, retryDelay: 400 }),
});

const excluded = () => {
  const list = (process.env.REWARDS_EXCLUDED_WALLETS ?? "").split(",").map((a) => a.trim()).filter(Boolean);
  return list.length ? list : REWARDS_EXCLUDED;
};
/** The first one set. NEXT_PUBLIC_VLM_TOKEN is the name the rest of the site uses. */
export const vlmToken = (): Address | undefined => {
  const token = [process.env.VLM_TOKEN_ADDRESS, process.env.NEXT_PUBLIC_VLM_TOKEN_ADDRESS, process.env.NEXT_PUBLIC_VLM_TOKEN].map((v) => v?.trim()).find(Boolean);
  return token && isAddress(token, { strict: false }) ? getAddress(token) : undefined;
};

/** Runs every job, a few at a time, and keeps their order. */
async function pool<T, R>(items: readonly T[], job: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await job(items[i]!); }
  }));
  return out;
}

const timestampOf = async (block: number) => Number((await client.getBlock({ blockNumber: BigInt(block) })).timestamp);

let startBlock: number | undefined;
/** The first block at or after the start. Searches back only as far as it must, since Ink makes about one block a second. */
async function findStartBlock(head: { number: number; timestamp: number }): Promise<number> {
  const fixed = process.env.REWARDS_START_BLOCK?.trim();
  if (fixed && /^\d+$/.test(fixed)) return Number(fixed);
  if (startBlock !== undefined) return startBlock;
  let low = Math.max(0, head.number - (head.timestamp - REWARDS_START) - 2 * CHUNK); // kept before the start
  if (low > 0 && (await timestampOf(low)) >= REWARDS_START) low = 0;
  let high = head.number; // kept at or after it
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if ((await timestampOf(middle)) >= REWARDS_START) high = middle;
    else low = middle;
  }
  return (startBlock = high);
}

async function readTransfers(from: number, to: number): Promise<RewardTransfer[]> {
  const logs = await client.getLogs({ address: PAYMENT_ASSETS.map((a) => a.address), event: transferEvent, args: { to: REWARDS_PAY_TO }, fromBlock: BigInt(from), toBlock: BigInt(to), strict: true });
  return logs.map((l) => ({
    asset: isAddressEqual(l.address, USDC.address) ? "usdc" : "usdt0", from: getAddress(l.args.from), value: l.args.value.toString(), block: Number(l.blockNumber), logIndex: l.logIndex, tx: l.transactionHash,
  }));
}

const chunks = new Map<number, RewardTransfer[]>();
/** Reads a range in pieces the node accepts, and reads each finished piece only once. */
async function scan(from: number, to: number, head: number): Promise<RewardTransfer[]> {
  const starts = Array.from({ length: Math.ceil((to - from + 1) / CHUNK) }, (_, i) => from + i * CHUNK);
  return (await pool(starts, async (start) => {
    const known = chunks.get(start);
    if (known) return known;
    const end = Math.min(start + CHUNK - 1, to);
    const found = await readTransfers(start, end);
    if (end === start + CHUNK - 1 && end <= head - SETTLED) chunks.set(start, found);
    return found;
  })).flat();
}

const spans = new Map<number, RewardTransfer[]>();
const savedSpan = unstable_cache((from: number, to: number) => scan(from, to, to + SETTLED), ["rewards-span", REWARDS_PAY_TO], { revalidate: false });

async function transfersSince(start: number, head: number): Promise<RewardTransfer[]> {
  const finished: number[] = [];
  let from = start;
  for (; from + SPAN - 1 <= head - SETTLED; from += SPAN) finished.push(from);
  const older = await pool(finished, async (first) => {
    const span = spans.get(first) ?? (await savedSpan(first, first + SPAN - 1));
    spans.set(first, span);
    return span;
  });
  return [...older.flat(), ...(from <= head ? await scan(from, head, head) : [])];
}

const times = new Map<number, string>();
async function timeOf(block: number): Promise<string> {
  const known = times.get(block) ?? new Date((await timestampOf(block)) * 1000).toISOString();
  times.set(block, known);
  return known;
}

async function load(): Promise<RewardsResponse> {
  const token = vlmToken();
  const reply = (status: RewardsResponse["status"], summary: RewardsResponse["summary"], entries: RewardEntry[]): RewardsResponse => ({
    status, startIso: REWARDS_START_ISO, updatedAt: new Date().toISOString(), payTo: REWARDS_PAY_TO, vlmConfigured: Boolean(token), prizes: REWARDS_PRIZES, summary, entries,
  });
  const nothing = { totalSpendUsd: "0.000000", totalCalls: 0, uniqueWallets: 0 };
  if (Date.now() < REWARDS_START * 1000) return reply("upcoming", nothing, []);

  const latest = await client.getBlock({ blockTag: "latest" });
  const head = { number: Number(latest.number), timestamp: Number(latest.timestamp) };
  if (head.timestamp < REWARDS_START) return reply("live", nothing, []); // the chain is a few seconds behind the clock
  const { summary, spenders } = rankSpenders(await transfersSince(await findStartBlock(head), head.number), excluded());
  const shown = spenders.slice(0, MAX_ENTRIES);
  const [held, lastTimes] = await Promise.all([
    Promise.all(shown.map((s) => (token ? client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [s.wallet] }).then((b) => b > 0n, () => null) : null))),
    pool(shown, (s) => timeOf(s.lastBlock)),
  ]);
  return reply("live", summary, shown.map((s, i) => ({ ...s, lastTimestamp: lastTimes[i]!, holdsVlm: held[i]! })));
}

let latest: { at: number; data: RewardsResponse } | undefined;
let running: Promise<RewardsResponse> | undefined;
/** Live standings, at most a minute old, or a few seconds with `refresh`. Everyone who asks at once shares one read. */
export async function getRewards(refresh = false): Promise<RewardsResponse> {
  const startedSince = latest?.data.status === "upcoming" && Date.now() >= REWARDS_START * 1000;
  if (latest && !startedSince && Date.now() - latest.at < (refresh ? MIN_GAP_MS : TTL_MS)) return latest.data;
  running ??= load().then((data) => { latest = { at: Date.now(), data }; return data; }).finally(() => { running = undefined; });
  return running;
}
