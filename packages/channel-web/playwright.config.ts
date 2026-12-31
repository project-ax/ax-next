import { defineConfig, devices } from '@playwright/test';

const PORT = 6009;

// The app screens' browser tests. Screenshots are made (pnpm stories:update) and checked (CI) in the same digest-pinned
// image as @project-ax/ui's, so the snapshot path carries no platform.
export default defineConfig({
  testDir: 'stories-test',
  snapshotPathTemplate: '{testDir}/__screenshots__/{arg}{ext}',
  fullyParallel: true,
  timeout: 60_000,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `http://127.0.0.1:${PORT}`,
    deviceScaleFactor: 1,
    timezoneId: 'UTC',
    locale: 'en-US',
  },
  projects: [
    { name: 'chromium' },
    {
      // Safari's engine. It only clicks through rows and menus: the screenshots are Chromium's.
      name: 'webkit',
      testMatch: 'rows-and-menus.spec.ts',
      use: { ...devices['Desktop Safari'], deviceScaleFactor: 1 },
      // Headless WebKit hangs with about five pages open at once. `--workers` on the command line doesn't raise this.
      workers: 1,
    },
  ],
  webServer: {
    command: 'node ../ui/stories-test/serve.mjs',
    url: `http://127.0.0.1:${PORT}/index.json`,
    env: { PORT: String(PORT), STORIES_ROOT: 'storybook-static' },
    reuseExistingServer: !process.env.CI,
  },
});
