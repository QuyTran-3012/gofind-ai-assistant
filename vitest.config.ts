import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    environment: "node",
    env: { DATA_DIR: ":memory:" },
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/eval/**"],
  },
});
