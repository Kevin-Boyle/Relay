import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  timeout: 90_000,
  reporter: 'list',
  use: {
    actionTimeout: 8000,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    // Some computers already have a browser and cannot download another one.
    launchOptions: process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {},
  },
});
