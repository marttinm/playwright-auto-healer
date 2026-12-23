import { test, expect } from '@playwright/test';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { AIProvider } from '../src/ai-provider';
import { resolveConfig } from '../src/config';

let server: Server;
let content: object[];
let request: any;
const savedEnv = { ...process.env };

test.beforeEach(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => (body += chunk));
    req.on('end', () => {
      request = JSON.parse(body);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: request.model, content, stop_reason: 'end_turn' }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  delete process.env.ANTHROPIC_MODEL;
});

test.afterEach(async () => {
  process.env = { ...savedEnv };
  await new Promise(resolve => server.close(resolve));
});

const suggest = () => new AIProvider('anthropic', 'test-key').suggestSelector('#old', '<button id="new">');

test('finds the suggestion after a thinking block', async () => {
  content = [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text: '#new' }];
  expect(await suggest()).toBe('#new');
});

test('suggests nothing when the response has no text', async () => {
  content = [{ type: 'thinking', thinking: '', signature: 'x' }];
  expect(await suggest()).toBe('');
});

test('uses a current model by default, with room for thinking', async () => {
  content = [{ type: 'text', text: '#new' }];
  await suggest();
  expect(request.model).toBe('claude-haiku-5-5');
  expect(request.max_tokens).toBeGreaterThanOrEqual(4096);
  expect(resolveConfig({ aiProvider: 'anthropic' }).anthropicModel).toBe('claude-haiku-5-5');
});
