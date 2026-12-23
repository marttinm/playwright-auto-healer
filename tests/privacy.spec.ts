import { test, expect } from '@playwright/test';
import { createServer, type Server } from 'http';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import type { AddressInfo } from 'net';
import { join } from 'path';
import { AutoHealer } from '../src/healer';
import type { HealerConfig } from '../src/types';
import { clearHealerEnv } from './helpers';

// Speaks Ollama's protocol and keeps the prompts it receives.
let server: Server;
let prompts: string[];
let config: HealerConfig;
let logsDir: string;

test.beforeAll(async () => {
  server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    prompts.push(JSON.parse(body).messages[0].content);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ message: { role: 'assistant', content: '#target' }, done: true }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

test.afterAll(() => { server.close(); });

test.beforeEach(({}, testInfo) => {
  clearHealerEnv();
  prompts = [];
  logsDir = join(testInfo.outputDir, '.playwright-healer', 'logs');
  config = {
    aiProvider: 'ollama',
    ollamaBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    projectPath: testInfo.outputDir,
  };
});

const PRIVATE_CASES = [
  { name: 'a text input', html: '<input id="field" value="my-secret">' },
  { name: 'a password input', html: '<input id="field" type="password" value="my-secret">' },
  { name: 'an input of unknown type', html: '<input id="field" type="custom" value="my-secret">' },
  { name: 'a hidden input', html: '<input id="field" type="hidden" value="my-secret">' },
  { name: 'a textarea', html: '<textarea id="field">my-secret</textarea>' },
  { name: 'an editable element', html: '<div id="field" contenteditable>Hi <b>my-secret</b></div>' },
  { name: 'a plaintext-only element', html: '<div id="field" contenteditable="plaintext-only">my-secret</div>' },
  { name: 'an input in a template', html: '<template><input id="field" type="hidden" value="my-secret"></template>' },
  { name: 'a textarea in a nested template', html: '<template><template><textarea id="field">my-secret</textarea></template></template>' },
  { name: 'an input next to an SVG template', html: '<svg><template></template></svg><input id="field" value="my-secret">' },
  { name: 'a non-editable part of an editor', html: '<div id="field" contenteditable><span contenteditable="false">my-secret</span></div>' },
  { name: 'a link in an editable element', html: '<div id="field" contenteditable><a href="https://my-secret">x</a></div>' },
];

for (const { name, html } of PRIVATE_CASES) {
  test(`does not send or save the content of ${name}`, async ({ page }) => {
    await page.setContent(`<body>${html}<button id="target">Save</button></body>`);
    expect((await new AutoHealer(config).healSelector(page, '#old')).success).toBe(true);
    expect(prompts[0]).toContain('id="field"');
    expect(prompts[0]).not.toContain('my-secret');
    const [snapshot] = readdirSync(logsDir);
    expect(readFileSync(join(logsDir, snapshot), 'utf-8')).not.toContain('my-secret');
  });
}

test('does not send text typed by the test', async ({ page }) => {
  // Like React, this page copies what is typed to the value attribute
  await page.setContent(`<input id="user" oninput="this.setAttribute('value', this.value)">
    <div id="editor" contenteditable></div><button id="target">Save</button>`);
  await page.locator('#user').fill('my-secret');
  await page.locator('#editor').fill('my-secret');
  await new AutoHealer(config).healSelector(page, '#old');
  expect(prompts[0]).not.toContain('my-secret');
});

test('still sends what the model needs to find elements', async ({ page }) => {
  const kept = [
    '<input type="submit" value="Log in">',
    '<input type="button" value="Cancel">',
    '<input type="radio" name="plan" value="pro">',
    '<input id="user" name="user" placeholder="Your name" data-test="user">',
    '<div id="editor" contenteditable="true"><p data-placeholder="Write here"></p></div>',
    '<div contenteditable="false">Terms</div>',
    '<div contenteditable="true"><div contenteditable="false"><button title="Delete">Delete <b>block</b></button></div></div>',
    '<button id="target">Save</button>',
  ];
  await page.setContent(kept.join(''));
  await new AutoHealer(config).healSelector(page, '#old');
  for (const html of kept) expect(prompts[0]).toContain(html);
});

test('does not change the page or run its custom elements again', async ({ page }) => {
  await page.setContent('<x-counter></x-counter><input id="user" value="kept"><div id="editor" contenteditable>kept</div><button id="target">Save</button>');
  await page.evaluate(() => {
    const w = globalThis as any;
    w.created = 0;
    w.customElements.define('x-counter', class extends w.HTMLElement { constructor() { super(); w.created++; } });
  });
  const before = await page.content();
  await new AutoHealer(config).healSelector(page, '#old');
  expect(await page.content()).toBe(before);
  expect(await page.evaluate(() => (globalThis as any).created)).toBe(1);
});

test('sends the previous HTML, but not the one saved by versions that kept typed text', async ({ page }) => {
  await page.setContent('<p>first visit</p><button id="target">Save</button>');
  mkdirSync(logsDir, { recursive: true });
  writeFileSync(join(logsDir, '_old_dom.html'), '<input value="my-secret">');
  await new AutoHealer(config).healSelector(page, '#old');
  expect(prompts[0]).not.toContain('my-secret');

  await page.setContent('<p>second visit</p><button id="target">Save</button>');
  await new AutoHealer(config).healSelector(page, '#old');
  expect(prompts[1]).toContain('Previous HTML:');
  expect(prompts[1]).toContain('first visit');
});
