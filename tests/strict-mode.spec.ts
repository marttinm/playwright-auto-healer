import { test, expect } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { parseArgs, runScan } from '../src/cli';
import { clearHealerEnv } from './helpers';

const originalArgv = process.argv;
const originalCwd = process.cwd();
const originalLog = console.log;
const originalError = console.error;
let output: string[];

const record = (status: 'healed' | 'failed') => JSON.stringify({
  file: 'login.spec.ts', line: 12, originalSelector: '#old', newSelector: '#new', status, timestamp: '2025-01-01T00:00:00Z',
}) + '\n';

test.beforeEach(({}, testInfo) => {
  clearHealerEnv();
  mkdirSync(testInfo.outputDir, { recursive: true });
  process.chdir(testInfo.outputDir);
  output = [];
  console.log = console.error = (...args: unknown[]) => { output.push(args.join(' ')); };
});

test.afterEach(() => {
  process.chdir(originalCwd);
  process.argv = originalArgv;
  console.log = originalLog;
  console.error = originalError;
});

/** Runs the scan with a stand-in for Playwright that leaves these records and exits with this code. */
function scan(options: { strict: boolean; records: string; exitCode?: number }): Promise<number> {
  writeFileSync('records.txt', options.records);
  writeFileSync('fake-playwright.js', `
    const fs = require('fs'), path = require('path');
    const file = process.env.PLAYWRIGHT_HEALER_RESULTS_FILE;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, fs.readFileSync('records.txt'));
    process.exit(${options.exitCode ?? 0});`);
  return runScan({ command: ['node', 'fake-playwright.js'], strict: options.strict });
}

test('without --strict, a healed selector does not fail the scan', async () => {
  expect(await scan({ strict: false, records: record('healed') })).toBe(0);
});

test('with --strict, a healed selector fails the scan and is listed', async () => {
  expect(await scan({ strict: true, records: record('healed') })).toBe(1);
  expect(output.join('\n')).toContain('login.spec.ts:12  #old -> #new');
  const report = JSON.parse(readFileSync(join('.playwright-healer', 'recommendations', 'selector-recommendations.json'), 'utf-8'));
  expect(report.stats.healed).toBe(1);
});

test('with --strict, a scan without healings passes', async () => {
  expect(await scan({ strict: true, records: '' })).toBe(0);
});

test('with --strict, the exit code of Playwright is kept when it fails', async () => {
  expect(await scan({ strict: true, records: record('healed'), exitCode: 3 })).toBe(3);
});

test('unreadable results fail only a strict scan', async () => {
  expect(await scan({ strict: true, records: '{"file": "log' })).toBe(1);
  expect(await scan({ strict: false, records: '{"file": "log' })).toBe(0);
  expect(output.join('\n')).toContain('Could not read the healing results');
});

test('results of a previous scan are not counted', async () => {
  expect(await scan({ strict: true, records: record('healed') })).toBe(1);
  expect(await scan({ strict: true, records: '' })).toBe(0);
});

test('a scan started by another scan keeps the results already recorded', async () => {
  process.env.PLAYWRIGHT_HEALER_RESULTS_FILE = join(process.cwd(), 'outer.jsonl');
  writeFileSync('outer.jsonl', record('healed'));
  await scan({ strict: false, records: '' });
  expect(readFileSync('outer.jsonl', 'utf-8')).toBe(record('healed'));
});

test('a misplaced --strict is an error instead of being ignored', () => {
  const originalExit = process.exit;
  process.exit = ((code?: number) => { throw new Error(`exit ${code}`); }) as typeof process.exit;
  try {
    process.argv = ['node', 'cli.js', 'scan', 'npm run e2e', '--strict'];
    expect(() => parseArgs()).toThrow('exit 1');
    expect(output.join('\n')).toContain('right after "scan"');
  } finally {
    process.exit = originalExit;
  }
});

test('--strict is read before the command and not passed to it', () => {
  process.argv = ['node', 'cli.js', 'scan', '--strict', 'npx playwright test'];
  expect(parseArgs()).toEqual({ command: ['npx', 'playwright', 'test'], strict: true });
  process.argv = ['node', 'cli.js', 'scan', '--strict'];
  expect(parseArgs()).toEqual({ command: ['npx', 'playwright', 'test'], strict: true });
});
