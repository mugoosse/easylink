import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.example.jsonc" },
      remoteBindings: false,
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
          API_TOKEN: "test-token",
          SIGNING_SECRET: "test-signing-secret",
        },
      },
    }),
  ],
  test: { include: ["test/**/*.test.ts"], testTimeout: 15_000 },
}));
