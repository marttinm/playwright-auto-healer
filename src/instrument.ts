type PlaywrightPage = any;
import { AutoHealer } from './healer';
import { HealerConfig } from './types';
import { writeFileSync, existsSync, readFileSync, mkdirSync } from 'fs';
import { join } from 'path';

interface HealingResult {
  file: string;
  line: number;
  originalSelector: string;
  newSelector?: string;
  selectorType?: 'getByRole' | 'getByLabel' | 'getByPlaceholder' | 'getByText' | 'getByTestId' | 'getByTitle' | 'cssSelector' | 'unknown';
  status: 'healed' | 'failed';
  timestamp: string;
}

const globalHealingCache = new Map<string, { newSelector: string; success: boolean }>();

// Methods that perform actions on elements and should be healed on failure.
// This list covers the Playwright Locator action methods that interact with elements.
const HEALABLE_ACTIONS = new Set([
  'click',
  'dblclick',
  'check',
  'uncheck',
  'fill',
  'clear',
  'type',
  'press',
  'hover',
  'tap',
  'selectOption',
  'setInputFiles',
  'setChecked',
  'scrollIntoViewIfNeeded',
  'dragTo',
  'pressSequentially',
]);

// Default timeout for the initial action attempt (before healing kicks in).
const INITIAL_TIMEOUT_MS = 5000;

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

function detectSelectorType(selector: string): HealingResult['selectorType'] {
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

function extractSelectorValue(selector: string, selectorType: HealingResult['selectorType']): string {
  if (!selector || selectorType === 'cssSelector' || selectorType === 'unknown') {
    return selector;
  }
  
  const match = selector.match(/\[(?:data-testid|placeholder|title|role|aria-label)=["']?([^"'\]]+)["']?\]/i);
  if (match) {
    return match[1];
  }
  
  const textMatch = selector.match(/^text=["']?([^"']+)["']?$/i);
  if (textMatch) {
    return textMatch[1];
  }
  
  return selector;
}

function saveHealingResult(result: HealingResult): void {
  const dir = join(process.cwd(), '.playwright-healer', 'temp');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  
  const filePath = join(dir, 'healing-results.json');
  let results: HealingResult[] = [];
  
  if (existsSync(filePath)) {
    try {
      results = JSON.parse(readFileSync(filePath, 'utf-8'));
    } catch (e) { }
  }
  
  results.push(result);
  writeFileSync(filePath, JSON.stringify(results, null, 2));
}

/**
 * Injects a default timeout into the options argument of a Playwright action,
 * but only if the user did not already specify one.
 *
 * Playwright action methods generally accept an optional options object as the
 * last argument. This function finds or creates that object and sets `timeout`
 * only if it's not already present.
 */
function injectDefaultTimeout(args: any[], defaultTimeout: number): any[] {
  const copy = [...args];

  // If the last arg is a plain object, inject timeout if missing
  const last = copy[copy.length - 1];
  if (last && typeof last === 'object' && !Array.isArray(last) && !(last instanceof Buffer)) {
    if (last.timeout === undefined) {
      copy[copy.length - 1] = { ...last, timeout: defaultTimeout };
    }
    return copy;
  }

  // If no options object exists, append one (safe for most Playwright actions)
  // But only do this for methods that accept an options-only signature.
  // Playwright methods generally tolerate an extra options arg at the end.
  copy.push({ timeout: defaultTimeout });
  return copy;
}

export function instrumentPage(page: PlaywrightPage, config: HealerConfig): void {
  const healer = new AutoHealer(config);
  const originalLocator = page.locator.bind(page);

  page.locator = function (selector: string, options?: any) {
    const locator = originalLocator(selector, options);

    for (const method of HEALABLE_ACTIONS) {
      const originalMethod = locator[method];
      if (typeof originalMethod !== 'function') continue;

      const boundOriginal = originalMethod.bind(locator);

      locator[method] = async function (...args: any[]) {
        // Inject a default timeout into the last argument if it's an options object,
        // but do NOT override an explicit timeout provided by the user.
        const argsWithTimeout = injectDefaultTimeout(args, INITIAL_TIMEOUT_MS);

        try {
          return await boundOriginal(...argsWithTimeout);
        } catch (error) {
          // 1. Check cache first
          const cached = globalHealingCache.get(selector);
          if (cached) {
            console.log(`Using cached healing: ${selector} -> ${cached.newSelector}`);
            if (cached.success) {
              return await page.locator(cached.newSelector)[method](...args);
            } else {
              throw error;
            }
          }

          // 2. Attempt AI healing
          console.log(`"${method}" failed on "${selector}", attempting AI healing...`);
          const result = await healer.healSelector(page, selector);

          if (result.success && result.newSelector) {
            console.log(`Healed: "${selector}" -> "${result.newSelector}"`);
            globalHealingCache.set(selector, { newSelector: result.newSelector, success: true });

            const selectorType = detectSelectorType(result.newSelector);
            const { file, line } = getCallerInfo();

            saveHealingResult({
              file,
              line,
              originalSelector: selector,
              newSelector: result.newSelector,
              selectorType,
              status: 'healed',
              timestamp: new Date().toISOString(),
            });

            try {
              return await page.locator(result.newSelector)[method](...args);
            } catch (healedError) {
              console.log(`Healed selector also failed: "${result.newSelector}"`);
              saveHealingResult({
                file,
                line,
                originalSelector: selector,
                newSelector: result.newSelector,
                selectorType,
                status: 'failed',
                timestamp: new Date().toISOString(),
              });
              throw error; // throw original error
            }
          } else {
            console.log(`Healing failed: ${result.error || 'No suggestion'}`);
            const selectorType = result.newSelector ? detectSelectorType(result.newSelector) : undefined;
            const { file, line } = getCallerInfo();

            saveHealingResult({
              file,
              line,
              originalSelector: selector,
              newSelector: result.newSelector,
              selectorType,
              status: 'failed',
              timestamp: new Date().toISOString(),
            });
            throw error;
          }
        }
      };
    }

    return locator;
  };
}