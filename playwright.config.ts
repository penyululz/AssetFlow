import { defineConfig } from "@playwright/test";

const port = process.env.E2E_PORT ?? "4410";

export default defineConfig({
  testDir: "tests/e2e",
  outputDir: "test-results/playwright",
  // One worker: the tests share one database and the build machine has little free memory.
  workers: 1,
  fullyParallel: false,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "npx tsx tests/e2e/server.ts",
    url: `http://127.0.0.1:${port}/api/ready`,
    timeout: 180_000,
    reuseExistingServer: false,
  },
  projects: [
    // The first-run check needs the empty database, so it runs alone and first; every other project waits for it.
    { name: "first-run", testMatch: /first-run\.spec\.ts/, use: { viewport: { width: 1280, height: 800 } } },
    { name: "desktop-1280", dependencies: ["first-run"], testMatch: /.*\.spec\.ts/, testIgnore: /first-run\.spec\.ts/, use: { viewport: { width: 1280, height: 800 } } },
    // Tablet: the layout and accessibility checks only.
    { name: "tablet-768", dependencies: ["first-run"], testMatch: /.*\.spec\.ts/, testIgnore: /first-run\.spec\.ts/, grep: /accessibility|§0/, use: { viewport: { width: 768, height: 1024 }, hasTouch: true } },
    {
      name: "phone-360",
      dependencies: ["first-run"],
      testMatch: /.*\.spec\.ts/,
      testIgnore: /first-run\.spec\.ts/,
      use: { viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true },
    },
  ],
});
