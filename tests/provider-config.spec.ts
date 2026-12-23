import { test, expect } from '@playwright/test';
import { AutoHealer } from '../src/healer';
import { setupAutoHealing } from '../src/setup';
import { clearHealerEnv } from './helpers';

test.beforeEach(clearHealerEnv);

test('AutoHealer uses the provider passed in code', () => {
  expect(() => new AutoHealer({ aiProvider: 'gemini' })).toThrow('GEMINI_API_KEY is required');
});

test('AutoHealer prefers the provider in code over AI_PROVIDER', () => {
  process.env.AI_PROVIDER = 'gemini';
  expect(() => new AutoHealer({ aiProvider: 'ollama' })).not.toThrow();
});

test('AutoHealer reads the key from the env var of the provider passed in code', () => {
  process.env.AI_PROVIDER = 'gemini';
  process.env.ANTHROPIC_API_KEY = 'test-key';
  expect(() => new AutoHealer({ aiProvider: 'anthropic' })).not.toThrow();
});

test('setupAutoHealing prefers the provider in code over AI_PROVIDER', () => {
  process.env.AI_PROVIDER = 'gemini';
  const originalLocator = () => ({});
  const page = { locator: originalLocator };
  setupAutoHealing(page, { aiProvider: 'ollama' });
  expect(page.locator).not.toBe(originalLocator);
});

test('never logs any part of the API key', () => {
  process.env.AI_PROVIDER = 'anthropic';
  const logs: string[] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => { logs.push(args.join(' ')); };
  try {
    new AutoHealer({ aiProvider: 'anthropic', apiKey: 'sk-ant-api03-SECRETSECRET' });
  } finally {
    console.log = originalLog;
  }
  expect(logs.join('\n')).not.toContain('sk-ant');
});
