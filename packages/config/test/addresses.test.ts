import { isAddress } from "viem";
import { expect, it } from "vitest";
import * as config from "../src";

it("writes every address with a valid checksum, or viem refuses to call it", () => {
  const found = Object.entries(config).filter(([, v]) => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v));
  expect(found.length).toBeGreaterThan(3);
  for (const [name, v] of found) expect(isAddress(v as string), name).toBe(true);
});
