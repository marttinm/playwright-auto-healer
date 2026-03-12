/**
 * Playwright test fixtures with auto-healing enabled.
 * Import from 'playwright-auto-healer' instead of '@playwright/test'
 * to automatically enable healing when run via CLI.
 */

import { setupAutoHealing } from './setup';

// Use dynamic imports to avoid compilation issues when @playwright/test is not installed
let test: any;
let expect: any;

try {
  const playwright = require('@playwright/test');
  const base = playwright.test;
  expect = playwright.expect;
  
  test = base.extend({
    page: async ({ page }: any, use: any) => {
      if (process.env.PLAYWRIGHT_HEALER_ACTIVE === 'true') {
        setupAutoHealing(page);
      }
      await use(page);
    },
  });
} catch (error) {
  // If @playwright/test is not available, create placeholder
  test = null;
  expect = null;
}

export { test, expect };
