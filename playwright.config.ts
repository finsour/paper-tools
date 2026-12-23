import { defineConfig, devices } from '@playwright/test';

/** Set PW_CHROMIUM to the path of a Chromium that is already installed, to use it instead of Playwright's own. */
const executablePath = process.env.PW_CHROMIUM;

/** Each page is built and then served, so the tests see what a bundler makes of the packages. */
const serve = (root: string, port: number) => ({
  command: `npx vite build ${root} && npx vite preview ${root} --port ${port} --strictPort`,
  url: `http://localhost:${port}/`,
  reuseExistingServer: false,
});

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: 'list',
  use: { trace: 'retain-on-failure' },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], launchOptions: executablePath ? { executablePath } : {} },
    },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: [serve('demo', 4173), serve('e2e/harness', 4174)],
});
