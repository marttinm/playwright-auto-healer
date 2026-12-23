import { test, expect } from '@playwright/test';
import { AIProvider } from '../src/ai-provider';

const realFetch = globalThis.fetch;
let urls: string[];

/** Fake Gemini API: only the available models answer, the rest return 404. */
function fakeGemini(available: string[], text: string) {
  urls = [];
  globalThis.fetch = async input => {
    const url = String(input);
    urls.push(url);
    const found = available.some(model => url.includes(`/models/${model}:`));
    const body = found
      ? { candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }] }
      : { error: { code: 404, message: 'model is not found', status: 'NOT_FOUND' } };
    return new Response(JSON.stringify(body), {
      status: found ? 200 : 404,
      headers: { 'content-type': 'application/json' },
    });
  };
}

test.afterEach(() => {
  globalThis.fetch = realFetch;
});

const suggest = () => new AIProvider('gemini', 'test-key').suggestSelector('#old', '<button id="new">');

test('asks a current model first, through the v1beta API', async () => {
  fakeGemini(['gemini-3.5-flash-lite'], '#new');
  expect(await suggest()).toBe('#new');
  expect(urls).toHaveLength(1);
  expect(urls[0]).toContain('/v1beta/models/gemini-3.5-flash-lite:');
});

test('falls back to the latest alias when the model is retired', async () => {
  fakeGemini(['gemini-flash-latest'], '#new');
  expect(await suggest()).toBe('#new');
});

test('removes code fences from the suggestion', async () => {
  fakeGemini(['gemini-3.5-flash-lite', 'gemini-1.5-flash'], '```css\n#new\n```');
  expect(await suggest()).toBe('#new');
});
