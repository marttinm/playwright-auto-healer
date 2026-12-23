import { test, expect } from '@playwright/test';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { setupAutoHealing } from '../src/setup';
import { withAutoHealing } from '../src/playwright-wrapper';
import { AutoHealer } from '../src/healer';
import type { HealerConfig } from '../src/types';
import { clearHealerEnv } from './helpers';

// Speaks Ollama's protocol and keeps the prompts it receives.
let server: Server;
let prompts: string[];
let suggestion: string;
let config: HealerConfig;

const FORM = '<input id="user"><button id="submit">Login</button>';

test.beforeAll(async () => {
  server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    prompts.push(JSON.parse(body).messages[0].content);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ message: { role: 'assistant', content: suggestion }, done: true }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

test.afterAll(() => { server.close(); });

test.beforeEach(async ({ page }, testInfo) => {
  clearHealerEnv();
  prompts = [];
  config = {
    aiProvider: 'ollama',
    ollamaBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    projectPath: testInfo.outputDir,
  };
  await page.setContent(FORM);
});

test('tells the model that a click failed', async ({ page }) => {
  suggestion = '#submit';
  setupAutoHealing(page, config);
  await page.locator('#action-click').click({ timeout: 300 });
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain('FAILED ACTION: click');
});

test('tells the model that a fill failed, without the typed value', async ({ page }) => {
  suggestion = '#user';
  setupAutoHealing(page, config);
  await page.locator('#action-fill').fill('my-secret', { timeout: 300 });
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain('FAILED ACTION: fill');
  expect(prompts[0]).not.toContain('my-secret');
});

test('PlaywrightHealer tells the model which action failed', async ({ page }) => {
  const healer = withAutoHealing(page, config);
  suggestion = '#submit';
  await healer.click('#wrapper-click');
  suggestion = '#user';
  await healer.fill('#wrapper-fill', 'x');
  expect(prompts).toHaveLength(2);
  expect(prompts[0]).toContain('FAILED ACTION: click');
  expect(prompts[1]).toContain('FAILED ACTION: fill');
});

test('healSelector still works without an action', async ({ page }) => {
  suggestion = '#submit';
  const result = await new AutoHealer(config).healSelector(page, '#manual');
  expect(result.newSelector).toBe('#submit');
  expect(prompts[0]).not.toContain('FAILED ACTION');
});

test('a healed click is not reused for a fill on the same selector', async ({ page }) => {
  setupAutoHealing(page, config);
  suggestion = '#submit';
  await page.locator('#shared-page').click({ timeout: 300 });
  suggestion = '#user';
  await page.locator('#shared-page').fill('x', { timeout: 300 });
  expect(prompts).toHaveLength(2);
  await expect(page.locator('#user')).toHaveValue('x');
});

test('a healed fill is not reused for a click on the same selector', async ({ page }) => {
  setupAutoHealing(page, config);
  suggestion = '#user';
  await page.locator('#shared-reverse').fill('x', { timeout: 300 });
  suggestion = '#submit';
  await page.locator('#shared-reverse').click({ timeout: 300 });
  expect(prompts).toHaveLength(2);
  await expect(page.locator('#submit')).toBeFocused();
});

test('AutoHealer caches healings per action', async ({ page }) => {
  const healer = new AutoHealer(config);
  suggestion = '#submit';
  await healer.healSelector(page, '#shared', 'waitFor');
  suggestion = '#user';
  expect((await healer.healSelector(page, '#shared', 'fill')).newSelector).toBe('#user');
  expect((await healer.healSelector(page, '#shared', 'waitFor')).newSelector).toBe('#submit');
  expect(prompts).toHaveLength(2);
});

test('the same action on the same selector asks the model only once', async ({ page }) => {
  setupAutoHealing(page, config);
  suggestion = '#submit';
  await page.locator('#repeated').click({ timeout: 300 });
  await page.locator('#repeated').click({ timeout: 300 });
  expect(prompts).toHaveLength(1);
});
