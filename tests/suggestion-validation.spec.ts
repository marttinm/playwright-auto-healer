import { test, expect } from '@playwright/test';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { setupAutoHealing } from '../src/setup';
import { AutoHealer } from '../src/healer';
import type { HealAction, HealerConfig } from '../src/types';
import { clearHealerEnv } from './helpers';

// Speaks Ollama's protocol and returns whatever suggestion the test sets.
let server: Server;
let suggestion: string;
let config: HealerConfig;

test.beforeAll(async () => {
  server = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ message: { role: 'assistant', content: suggestion }, done: true }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

test.afterAll(() => { server.close(); });

test.beforeEach(async ({ page }, testInfo) => {
  clearHealerEnv();
  config = {
    aiProvider: 'ollama',
    ollamaBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    projectPath: testInfo.outputDir,
  };
  await page.setContent(`
    <button class="action" id="save">Save</button><button class="action">Delete</button>
    <input id="name"><input id="terms" type="checkbox"><textarea id="notes"></textarea>
    <div id="editor" contenteditable="true">Text</div>
    <label id="email-label">Email <input id="email"></label>`);
});

test('rejects a suggestion that matches several elements', async ({ page }) => {
  suggestion = '.action';
  const result = await new AutoHealer(config).healSelector(page, '#gone', 'click');
  expect(result.success).toBe(false);
  expect(result.newSelector).toBe('.action');
  expect(result.error).toContain('matches 2 elements');
});

for (const action of ['fill', 'type'] as HealAction[]) {
  for (const target of ['#save', '#terms']) {
    test(`rejects ${target} for a ${action}`, async ({ page }) => {
      suggestion = target;
      const result = await new AutoHealer(config).healSelector(page, '#gone', action);
      expect(result.success).toBe(false);
      expect(result.error).toContain('does not accept text');
    });
  }
}

for (const target of ['#name', '#notes', '#editor', '#email-label']) {
  test(`accepts ${target} for a fill`, async ({ page }) => {
    suggestion = target;
    setupAutoHealing(page, config);
    await page.locator(`#gone-${target.slice(1)}`).fill('hello', { timeout: 300 });
    const filled = page.locator(target === '#email-label' ? '#email' : target);
    if (target === '#editor') await expect(filled).toHaveText('hello');
    else await expect(filled).toHaveValue('hello');
  });
}

test('accepts a button for a click, and any element without an action', async ({ page }) => {
  suggestion = '#save';
  const healer = new AutoHealer(config);
  expect((await healer.healSelector(page, '#gone', 'click')).success).toBe(true);
  expect((await healer.healSelector(page, '#gone')).success).toBe(true);
});

// Each expectation mirrors what Playwright itself does with #target. type() never waits, and
// does nothing without an error when the element cannot take the text.
const TARGET_CASES: Array<{ name: string; html: string; fill: boolean; type: boolean }> = [
  { name: 'input sharing a label with a checkbox', html: '<label><input type="checkbox"> Other <input id="target"></label>', fill: true, type: true },
  { name: 'editable element sharing a label with a checkbox', html: '<label><input type="checkbox"> <span id="target" contenteditable="true">x</span></label>', fill: true, type: true },
  { name: 'label', html: '<label id="target">Email <input></label>', fill: true, type: true },
  { name: 'text inside a label', html: '<label><span id="target">Email</span><input></label>', fill: true, type: false },
  { name: 'link inside a label', html: '<label><a href="#" id="target">Help</a><input></label>', fill: false, type: false },
  { name: 'label of a checkbox', html: '<label id="target">Terms <input type="checkbox"></label>', fill: false, type: false },
  { name: 'rich editor', html: '<div id="target" contenteditable="true"><p>x</p></div>', fill: true, type: true },
  { name: 'paragraph inside a rich editor', html: '<div contenteditable="true"><p id="target">x</p></div>', fill: true, type: false },
  { name: 'readonly input', html: '<input id="target" readonly>', fill: true, type: false },
  { name: 'disabled input', html: '<input id="target" disabled>', fill: true, type: false },
  { name: 'input in a disabled fieldset', html: '<fieldset disabled><input id="target"></fieldset>', fill: true, type: false },
  { name: 'label of a disabled input', html: '<label id="target">Email <input disabled></label>', fill: true, type: false },
];

for (const { name, html, ...expected } of TARGET_CASES) {
  for (const action of ['fill', 'type'] as const) {
    test(`${expected[action] ? 'accepts' : 'rejects'} a ${name} for a ${action}`, async ({ page }) => {
      await page.setContent(html);
      suggestion = '#target';
      const result = await new AutoHealer(config).healSelector(page, '#gone', action);
      expect(result.success).toBe(expected[action]);
    });
  }
}
