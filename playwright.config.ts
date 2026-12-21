/**
 * Browser tests: `bunx playwright test`. They build the app and start the server against a
 * database of their own, which tests/e2e/server.ts empties first.
 *
 * Environment:
 *   E2E_DATABASE_URL  the test database, dropped and created on every run
 *                     (default postgres://athena:test@127.0.0.1:55432/athena_e2e;
 *                     the user needs CREATEDB, and Postgres needs pgvector)
 *   E2E_PORT          port of the test server (default 3210)
 *   E2E_USERNAME      the first admin of the run (default admin)
 *   E2E_PASSWORD      their password (default e2e-password-1234567)
 *
 * The test files are *.e2e.ts, so `bun test` does not pick them up.
 */

import { defineConfig, devices } from '@playwright/test'

const port = Number(process.env.E2E_PORT ?? 3210)
const baseURL = `http://localhost:${port}`

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.e2e.ts',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: { baseURL, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'bun run build && bun tests/e2e/server.ts',
    url: `${baseURL}/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      DATABASE_URL:
        process.env.E2E_DATABASE_URL ?? 'postgres://athena:test@127.0.0.1:55432/athena_e2e',
      PORT: String(port),
      PUBLIC_URL: baseURL,
      ADMIN_USERNAME: process.env.E2E_USERNAME ?? 'admin',
      ADMIN_PASSWORD: process.env.E2E_PASSWORD ?? 'e2e-password-1234567',
      // Nothing listens here: search falls back to keywords, as when TEI is down.
      EMBEDDINGS_URL: 'http://127.0.0.1:9',
      TRUST_PROXY: '0',
    },
  },
})
