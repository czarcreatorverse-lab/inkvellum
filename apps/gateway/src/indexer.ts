import { creditPoolEvents, eip3009Abi, PAYMENT_ASSETS, vellumVaultAbi, type PoolEvent } from "@vellum-ink/config";
import { parseAbiItem, type Address, type Log } from "viem";
import type { InkClient } from "./chain";
import type { Env } from "./env";
import type { Store } from "./store";

/** Ink's public RPC refuses eth_getLogs over more than 1,000 blocks. */
const LOG_RANGE = 1_000n;
/**
 * Each pass re-reads this many blocks. With several RPC nodes, one that lags can answer
 * for blocks it has not seen yet, silently missing events. Repeats cost nothing: every event is stored once.
 */
const OVERLAP = 60n;
const SAFE_CONFIRMATIONS = 30n;
const POLL_MS = 15_000;
const transferEvent = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");

type AnyLog = Log & { eventName: string; args: Record<string, unknown> };

/** Follows vault and credit pool events into balances, and into the history behind credit scores. */
export class Indexer {
  private running?: Promise<void>;
  private lastRun = 0;

  constructor(private readonly env: Env, private readonly client: InkClient, private readonly store: Store) {}

  get enabled(): boolean {
    return Boolean(this.env.VELLUM_CREDIT_POOL_ADDRESS || this.env.VAULT_ADDRESSES?.length);
  }

  /** Catches up with new draws now, so a borrower can spend straight away. Shared by concurrent callers, at most twice a second. */
  async poolNow(): Promise<void> {
    if (!this.env.VELLUM_CREDIT_POOL_ADDRESS) return;
    if (!this.running && Date.now() - this.lastRun < 500) return;
    this.running ??= this.syncPool().finally(() => { this.running = undefined; this.lastRun = Date.now(); });
    await this.running.catch((e) => console.warn(`[gateway] credit pool sync will retry: ${(e as Error).message}`));
  }

  start(): () => void {
    if (!this.enabled) return () => {};
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        await this.poolNow();
        await this.syncVaults();
        await this.syncIncoming();
      } catch (e) {
        console.warn(`[gateway] indexing will retry: ${(e as Error).message}`);
      } finally {
        busy = false;
      }
    };
    void tick();
    const timer = setInterval(tick, POLL_MS);
    return () => clearInterval(timer);
  }

  /** The cursor only moves once a range is stored. */
  private async follow(key: string, start: bigint, confirmations: bigint, handle: (from: bigint, to: bigint) => Promise<void>): Promise<void> {
    const head = (await this.client.getBlockNumber({ cacheTime: 0 })) - confirmations; // viem would otherwise reuse a block number for 4s
    const saved = await this.store.getMeta(key);
    let from = saved ? BigInt(saved) - OVERLAP : start;
    if (from < start) from = start;
    while (from <= head) {
      const to = from + LOG_RANGE - 1n < head ? from + LOG_RANGE - 1n : head;
      await handle(from, to);
      from = to + 1n;
      await this.store.setMeta(key, from.toString());
    }
  }

  async syncVaults(): Promise<void> {
    const vaults = this.env.VAULT_ADDRESSES;
    if (!vaults?.length) return;
    await this.follow(`credits:${[...vaults].sort().join(",")}`, this.env.VAULT_DEPLOY_BLOCK, SAFE_CONFIRMATIONS, async (fromBlock, toBlock) => {
      const logs = await this.client.getLogs({ address: vaults, event: vellumVaultAbi[5], fromBlock, toBlock, strict: true });
      for (const log of logs) await this.store.deposit(`${log.transactionHash}:${log.logIndex}`, log.args.user, log.args.netCreditUsdc, "yield");
    });
  }

  async syncPool(): Promise<void> {
    const pool = this.env.VELLUM_CREDIT_POOL_ADDRESS;
    if (!pool) return;
    await this.follow(`pool:${pool}`, this.env.VELLUM_CREDIT_POOL_DEPLOY_BLOCK, BigInt(this.env.CREDIT_CONFIRMATIONS), async (fromBlock, toBlock) => {
      const logs = (await this.client.getLogs({ address: pool, events: creditPoolEvents, fromBlock, toBlock, strict: true })) as unknown as AnyLog[];
      const times = await this.blockTimes(logs);
      for (const log of logs) {
        const id = `${log.transactionHash}:${log.logIndex}`;
        const a = log.args;
        if (log.eventName === "InferenceCreditDrawn") await this.store.deposit(id, a.agent as Address, a.principal as bigint, "loan");
        if (log.eventName === "InferenceCreditFunded") {
          await this.store.deposit(id, a.user as Address, a.netCreditUsdc as bigint, "yield");
          continue; // money only; it says nothing about borrowing
        }
        const args = Object.fromEntries(Object.entries(a).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v]));
        await this.store.savePoolEvent({
          ...args, type: log.eventName, id, block: Number(log.blockNumber), logIndex: log.logIndex, time: times.get(log.blockNumber)!, tx: log.transactionHash,
        } as unknown as PoolEvent);
      }
    });
  }

  /** x402 payments received by agents that have ever had a line: a transfer in the same transaction as a used authorization. */
  async syncIncoming(): Promise<void> {
    const pool = this.env.VELLUM_CREDIT_POOL_ADDRESS;
    if (!pool) return;
    const agents = [...new Set((await this.store.poolEvents()).filter((e) => e.type === "LineOpened").map((e) => e.agent))];
    const address = PAYMENT_ASSETS.map((a) => a.address);
    await this.follow(`incoming:${pool}`, this.env.VELLUM_CREDIT_POOL_DEPLOY_BLOCK, SAFE_CONFIRMATIONS, async (fromBlock, toBlock) => {
      if (!agents.length) return;
      const transfers = await this.client.getLogs({ address, event: transferEvent, args: { to: agents }, fromBlock, toBlock, strict: true });
      if (!transfers.length) return;
      const used = await this.client.getLogs({ address, event: eip3009Abi[2], args: { authorizer: [...new Set(transfers.map((t) => t.args.from))] }, fromBlock, toBlock, strict: true });
      const authorized = new Set(used.map((u) => `${u.transactionHash}:${u.args.authorizer}`));
      const paid = transfers.filter((t) => t.args.value > 0n && t.args.from !== t.args.to && authorized.has(`${t.transactionHash}:${t.args.from}`));
      const times = await this.blockTimes(paid);
      for (const t of paid) await this.store.saveIncoming({ id: `${t.transactionHash}:${t.logIndex}`, payee: t.args.to, payer: t.args.from, time: times.get(t.blockNumber)! });
    });
  }

  private async blockTimes(logs: readonly { blockNumber: bigint | null }[]): Promise<Map<bigint | null, number>> {
    const out = new Map<bigint | null, number>();
    for (const blockNumber of new Set(logs.map((l) => l.blockNumber!))) out.set(blockNumber, Number((await this.client.getBlock({ blockNumber })).timestamp));
    return out;
  }
}
