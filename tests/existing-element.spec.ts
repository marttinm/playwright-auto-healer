import { test, expect, type Page } from '@playwright/test';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { setupAutoHealing } from '../src/setup';
import { withAutoHealing } from '../src/playwright-wrapper';
import { AutoHealer } from '../src/healer';
import type { HealerConfig } from '../src/types';
import { clearHealerEnv } from './helpers';

// Speaks Ollama's protocol and always suggests the wrong button.
let server: Server;
let aiCalls: number;
let suggestion: string;
let config: HealerConfig;

const DECOY = `<button id="decoy" onclick="document.title = 'decoy clicked'">Delete</button>`;

test.beforeAll(async () => {
  server = createServer((_req, res) => {
    aiCalls++;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ message: { role: 'assistant', content: suggestion }, done: true }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

test.afterAll(() => { server.close(); });

test.beforeEach(({}, testInfo) => {
  clearHealerEnv();
  aiCalls = 0;
  suggestion = '#decoy';
  config = {
    aiProvider: 'ollama',
    ollamaBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    projectPath: testInfo.outputDir,
  };
});

async function expectNoHealing(page: Page, action: Promise<unknown>) {
  await expect(action).rejects.toThrow('Timeout 300ms');
  expect(aiCalls).toBe(0);
  expect(await page.title()).not.toBe('decoy clicked');
}

test('does not heal a click on a disabled button', async ({ page }) => {
  await page.setContent(`<button id="disabled-save" disabled>Save</button>${DECOY}`);
  setupAutoHealing(page, config);
  await expectNoHealing(page, page.locator('#disabled-save').click({ timeout: 300 }));
});

test('does not heal a click on a button covered by an overlay', async ({ page }) => {
  await page.setContent(`<button id="covered-save">Save</button>${DECOY}
    <div style="position:fixed;inset:0;background:white"></div>`);
  setupAutoHealing(page, config);
  await expectNoHealing(page, page.locator('#covered-save').click({ timeout: 300 }));
});

test('does not heal a fill on a disabled input', async ({ page }) => {
  await page.setContent(`<input id="disabled-name" disabled>${DECOY}`);
  setupAutoHealing(page, config);
  await expectNoHealing(page, page.locator('#disabled-name').fill('x', { timeout: 300 }));
});

test('does not reuse a cached healing once the original element exists', async ({ page }) => {
  await page.setContent(DECOY);
  setupAutoHealing(page, config);
  await page.locator('#cached-save').click({ timeout: 300 });

  aiCalls = 0;
  await page.setContent(`<title></title><button id="cached-save" disabled>Save</button>${DECOY}`);
  await expectNoHealing(page, page.locator('#cached-save').click({ timeout: 300 }));
});

test('PlaywrightHealer does not heal an element that exists', async ({ page }) => {
  await page.setContent(`<div id="hidden-box" hidden>Box</div>${DECOY}`);
  await expectNoHealing(page, withAutoHealing(page, config).waitFor('#hidden-box', 300));
});

test('healSelector reports that the element exists', async ({ page }) => {
  await page.setContent(`<button id="manual-save" disabled>Save</button>${DECOY}`);
  const result = await new AutoHealer(config).healSelector(page, '#manual-save');
  expect(result.success).toBe(false);
  expect(result.error).toContain('exists');
  expect(aiCalls).toBe(0);
});

test('still heals when nothing matches the selector', async ({ page }) => {
  await page.setContent(DECOY);
  setupAutoHealing(page, config);
  await page.locator('#gone').click({ timeout: 300 });
  expect(aiCalls).toBe(1);
  expect(await page.title()).toBe('decoy clicked');
});

test('does not loop when cached healings point at each other', async ({ page }) => {
  setupAutoHealing(page, config);
  suggestion = '#cycle-b';
  await page.setContent('<button id="cycle-b">B</button>');
  await page.locator('#cycle-a').click({ timeout: 300 });
  suggestion = '#cycle-a';
  await page.setContent('<button id="cycle-a">A</button>');
  await page.locator('#cycle-b').click({ timeout: 300 });

  await page.setContent('<p>Neither button</p>');
  await expect(page.locator('#cycle-a').click({ timeout: 300 })).rejects.toThrow('Timeout 300ms');
});
