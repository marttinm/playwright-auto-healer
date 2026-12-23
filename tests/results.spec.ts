import { test, expect } from '@playwright/test';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { writeFileSync } from 'fs';
import { join } from 'path';
import { setupAutoHealing, getHealingResults } from '../src/setup';
import { withAutoHealing } from '../src/playwright-wrapper';
import type { HealerConfig } from '../src/types';
import { clearHealerEnv } from './helpers';

let server: Server;
let config: HealerConfig;

test.beforeAll(async () => {
  server = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ message: { role: 'assistant', content: '#save' }, done: true }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

test.afterAll(() => { server.close(); });

test.beforeEach(async ({ page }, testInfo) => {
  clearHealerEnv();
  process.env.PLAYWRIGHT_HEALER_RESULTS_FILE = join(testInfo.outputDir, 'temp', 'results.jsonl');
  config = {
    aiProvider: 'ollama',
    ollamaBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    projectPath: testInfo.outputDir,
  };
  await page.setContent('<button id="save">Save</button>');
});

test.afterEach(() => { delete process.env.PLAYWRIGHT_HEALER_RESULTS_FILE; });

test('records a healing of the instrumented page', async ({ page }) => {
  setupAutoHealing(page, config);
  await page.locator('#recorded-page').click({ timeout: 300 });
  expect(getHealingResults()).toEqual([expect.objectContaining({
    file: 'results.spec.ts', line: 39, originalSelector: '#recorded-page', newSelector: '#save', status: 'healed',
  })]);
});

test('records a healing of PlaywrightHealer', async ({ page }) => {
  await withAutoHealing(page, config).click('#recorded-wrapper');
  expect(getHealingResults()).toEqual([expect.objectContaining({
    file: 'results.spec.ts', line: 46, originalSelector: '#recorded-wrapper', newSelector: '#save', status: 'healed',
  })]);
});

test('records a rejected suggestion of PlaywrightHealer as failed', async ({ page }) => {
  await expect(withAutoHealing(page, config).fill('#recorded-failure', 'x')).rejects.toThrow();
  expect(getHealingResults()).toEqual([expect.objectContaining({ status: 'failed' })]);
});

test('does not record a selector of PlaywrightHealer that is not broken', async ({ page }) => {
  await page.setContent('<button id="save" style="display:none">Save</button>');
  await expect(withAutoHealing(page, config).waitFor('#save', 300)).rejects.toThrow();
  expect(getHealingResults()).toEqual([]);
});

test('never uses a healing that could not be recorded', async ({ page }, testInfo) => {
  const notAFolder = testInfo.outputPath('file');
  writeFileSync(notAFolder, '');
  process.env.PLAYWRIGHT_HEALER_RESULTS_FILE = join(notAFolder, 'results.jsonl');
  setupAutoHealing(page, config);
  await expect(page.locator('#unrecorded').click({ timeout: 300 })).rejects.toThrow();
  await expect(page.locator('#unrecorded').click({ timeout: 300 })).rejects.toThrow();
});

test('has no results when nothing was healed', () => {
  expect(getHealingResults()).toEqual([]);
});
