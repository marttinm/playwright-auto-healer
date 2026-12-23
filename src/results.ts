import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'fs';
import { dirname, join } from 'path';

export interface HealingRecord {
  file: string;
  line: number;
  originalSelector: string;
  newSelector?: string;
  selectorType?: 'getByRole' | 'getByLabel' | 'getByPlaceholder' | 'getByText' | 'getByTestId' | 'getByTitle' | 'cssSelector' | 'unknown';
  status: 'healed' | 'failed';
  timestamp: string;
}

/** The CLI sets the variable, so it reads the file its tests write even if they run in another folder. */
export function getResultsFile(): string {
  return process.env.PLAYWRIGHT_HEALER_RESULTS_FILE ||
    join(process.cwd(), '.playwright-healer', 'temp', 'healing-results.jsonl');
}

/** Appends one line per result: parallel workers never rewrite, and so never lose, each other's results. */
export function recordHealing(originalSelector: string, newSelector: string | undefined, status: 'healed' | 'failed'): void {
  const record: HealingRecord = {
    ...getCallerInfo(),
    originalSelector,
    newSelector,
    selectorType: newSelector ? detectSelectorType(newSelector) : undefined,
    status,
    timestamp: new Date().toISOString()
  };
  const file = getResultsFile();
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(record) + '\n');
}

/** Throws if a line is damaged, so that callers can tell "nothing was healed" from "cannot know". */
export function loadHealingRecords(): HealingRecord[] {
  const file = getResultsFile();
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf-8').split('\n').filter(line => line.trim()).map(line => JSON.parse(line));
}

export function clearHealingRecords(): void {
  rmSync(getResultsFile(), { force: true });
}

function getCallerInfo(): { file: string; line: number } {
  const stack = new Error().stack;
  if (!stack) return { file: 'unknown', line: 0 };
  
  const lines = stack.split('\n');
  for (const line of lines) {
    if (line.includes('.spec.') || line.includes('.test.')) {
      const match = line.match(/\((.+):(\d+):\d+\)/) || line.match(/at\s+(.+):(\d+):\d+/);
      if (match) {
        const filePath = match[1];
        const fileName = filePath.split(/[/\\]/).pop() || filePath;
        return { file: fileName, line: parseInt(match[2], 10) };
      }
    }
  }
  return { file: 'unknown', line: 0 };
}

function detectSelectorType(selector: string): HealingRecord['selectorType'] {
  if (!selector) return 'unknown';
  
  if (selector.match(/^\[role=["']?|role=/i)) return 'getByRole';
  if (selector.match(/^\[aria-label=["']?|aria-label=/i)) return 'getByRole';
  if (selector.match(/^\[for=["']?|label\[/i)) return 'getByLabel';
  if (selector.match(/^\[placeholder=["']?|placeholder=/i)) return 'getByPlaceholder';
  if (selector.match(/^\[data-testid=["']?|data-testid=/i)) return 'getByTestId';
  if (selector.match(/^\[data-test=["']?|data-test=/i)) return 'getByTestId';
  if (selector.match(/^\[data-cy=["']?|data-cy=/i)) return 'getByTestId';
  if (selector.match(/^\[title=["']?|title=/i)) return 'getByTitle';
  if (selector.match(/^text=|:has-text\(|:text\(/i)) return 'getByText';
  if (selector.match(/^#|^\.|^\[|^[a-z]+/i)) return 'cssSelector';
  
  return 'unknown';
}
