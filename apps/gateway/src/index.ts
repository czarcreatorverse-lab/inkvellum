import { serve } from "@hono/node-server";
import { createApp } from "./app";
import { Catalog } from "./catalog";
import { createInkClient } from "./chain";
import { loadEnv } from "./env";
import { Indexer } from "./indexer";
import { createFacilitators } from "./payments";
import { openStore } from "./store";

const env = loadEnv();
const store = await openStore(env.DATABASE_URL);
const client = createInkClient(env);
const catalog = new Catalog(env);
const facilitators = createFacilitators(env, client, fetch);
const indexer = new Indexer(env, client, store);
const app = createApp({ env, store, catalog, client, facilitators, indexer });

const stopPrices = catalog.start();
const stopIndexer = indexer.start();
const server = serve({ fetch: app.fetch, port: env.PORT, hostname: env.GATEWAY_HOST }, ({ port }) => {
  console.log(`[gateway] http://localhost:${port}  facilitators: ${facilitators.map((f) => f.name).join(", ") || "none"}`);
  const local = ["127.0.0.1", "localhost", "::1"].includes(env.GATEWAY_HOST);
  console.log(local ? "[gateway] reachable from this computer only. Set GATEWAY_HOST=0.0.0.0 to accept other devices." : `[gateway] accepting connections on ${env.GATEWAY_HOST}`);
  if (!env.PAY_TO_ADDRESS || !facilitators.length) console.warn("[gateway] quotes work, but paid calls are refused until PAY_TO_ADDRESS and a facilitator are set.");
});

// Let running calls finish and settle before exiting.
const shutdown = () => {
  stopPrices();
  stopIndexer();
  server.close(() => void store.close().then(() => process.exit(0)));
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
