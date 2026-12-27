#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { version } from "../package.json";
import { clientFromEnv } from "./env";
import { createServer } from "./server";

// stdout belongs to the MCP protocol, so messages for people go to stderr.
try {
  await createServer(clientFromEnv(), version).connect(new StdioServerTransport());
} catch (e) {
  console.error(`vellum-ink-mcp: ${(e as Error).message}`);
  process.exit(1);
}
