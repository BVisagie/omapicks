import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

const skipBuild = process.env.E2E_SKIP_BUILD === "1";
if (skipBuild && !existsSync(fileURLToPath(new URL("./dist/index.html", import.meta.url)))) {
  throw new Error("E2E_SKIP_BUILD=1 requires dist/index.html; run npm run build first.");
}

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  workers: process.env.CI ? 2 : undefined,
  use: {
    baseURL: "http://127.0.0.1:4173",
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {},
    trace: "retain-on-failure"
  },
  webServer: {
    command: skipBuild ? "node e2e/serve.mjs" : "npm run build && node e2e/serve.mjs",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: false
  }
});
