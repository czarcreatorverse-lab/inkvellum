import { defineConfig } from "tsup";

// The shared config package is private, so it is bundled into what gets published.
export default defineConfig({
  entry: ["src/index.ts", "src/cli.ts"],
  format: "esm",
  target: "node22",
  clean: true,
  noExternal: ["@vellum-ink/config"],
  // The path mapping makes its types part of the bundle too; otherwise they point at a package nobody can install.
  dts: { entry: "src/index.ts", compilerOptions: { paths: { "@vellum-ink/config": ["../config/src/index.ts"] } } },
});
