import { test, expect } from '@playwright/test';
import { setupAutoHealing } from '../src/setup';
import { clearHealerEnv } from './helpers';

test.beforeEach(async ({ page }) => {
  clearHealerEnv();
  await page.setContent('<p>No controls here</p>');
  // Unreachable AI server: healing fails and the original error is rethrown.
  setupAutoHealing(page, { ollamaBaseUrl: 'http://127.0.0.1:1' });
});

test('click respects the timeout given by the user', async ({ page }) => {
  await expect(page.locator('#missing').click({ timeout: 300 })).rejects.toThrow('Timeout 300ms');
});

test('fill respects the timeout given by the user', async ({ page }) => {
  await expect(page.locator('#missing').fill('x', { timeout: 300 })).rejects.toThrow('Timeout 300ms');
});

test('click defaults to 5 seconds when no timeout is given', async ({ page }) => {
  await expect(page.locator('#missing').click()).rejects.toThrow('Timeout 5000ms');
});
