import { test, expect } from '@playwright/test';
import { parseArgs } from '../src/cli';
import { clearHealerEnv } from './helpers';

const originalArgv = process.argv;
const originalExit = process.exit;
const originalError = console.error;
let errors: string[];

test.beforeEach(() => {
  clearHealerEnv();
  errors = [];
  process.argv = ['node', 'cli.js', 'scan', 'npx playwright test'];
  process.exit = ((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as typeof process.exit;
  console.error = (...args: unknown[]) => { errors.push(args.join(' ')); };
});

test.afterEach(() => {
  process.argv = originalArgv;
  process.exit = originalExit;
  console.error = originalError;
});

test('runs with the default Ollama provider without any API key', () => {
  expect(parseArgs()).toEqual({ command: ['npx', 'playwright', 'test'], strict: false });
});

test('runs with Anthropic without a Gemini key', () => {
  process.env.AI_PROVIDER = 'anthropic';
  process.env.ANTHROPIC_API_KEY = 'test-key';
  expect(parseArgs()).toEqual({ command: ['npx', 'playwright', 'test'], strict: false });
});

test('exits naming the missing key of the selected provider', () => {
  process.env.AI_PROVIDER = 'anthropic';
  process.env.GEMINI_API_KEY = 'irrelevant';
  expect(() => parseArgs()).toThrow('exit 1');
  expect(errors.join('\n')).toContain('ANTHROPIC_API_KEY');
});
