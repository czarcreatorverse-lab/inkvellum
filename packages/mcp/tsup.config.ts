import { defineConfig } from "tsup";

// The shared config package is private, so it is bundled into what gets published.
export default defineConfig({
  entry: ["src/index.ts", "src/cli.ts"],
  format: "esm",
  target: "node22",
  clean: true,
  noExternal: ["@vellum-ink/config"],
  dts: { entry: "src/index.ts", resolve: ["@vellum-ink/config"] },
});
