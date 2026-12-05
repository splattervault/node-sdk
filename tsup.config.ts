import { defineConfig } from "tsup";

export default defineConfig({
  // Two entries: the SDK, and the game-server helpers (session environment, TLS) that a game process imports.
  entry: { index: "src/index.ts", "game-server": "src/gameServer/index.ts" },
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: true,
  clean: true,
  target: "node20",
  platform: "node",
  splitting: false,
  treeshake: true,
  outDir: "dist"
});
