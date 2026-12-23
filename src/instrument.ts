type PlaywrightPage = any;
import { AutoHealer, elementExists, healingCacheKey } from './healer';
import { HealAction, HealerConfig } from './types';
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

// Short enough to leave time for healing within the test's own timeout
const DEFAULT_ACTION_TIMEOUT = 5000;

const globalHealingCache = new Map<string, { newSelector: string; success: boolean }>();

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

export function instrumentPage(page: PlaywrightPage, config: HealerConfig): void {
  const healer = new AutoHealer(config);
  // Healed retries use this one: going through the instrumented locator could heal in a loop
  const originalLocator = page.locator.bind(page);

  page.locator = function(selector: string, options?: any) {
    const locator = originalLocator(selector, options);
    const originalClick = locator.click?.bind(locator);
    const originalFill = locator.fill?.bind(locator);
    
    const healAndRetry = async (action: HealAction, error: any, result: any, actionFn: () => Promise<any>) => {
      if (result.success && result.newSelector) {
        console.log(`Healed: "${selector}" -> "${result.newSelector}"`);
        
        globalHealingCache.set(healingCacheKey(selector, action), { newSelector: result.newSelector, success: true });
        
        const selectorType = detectSelectorType(result.newSelector);
        const { file, line } = getCallerInfo();
        
        saveHealingResult({
          file,
          line,
          originalSelector: selector,
          newSelector: result.newSelector,
          selectorType: selectorType,
          status: 'healed',
          timestamp: new Date().toISOString()
        });
        
        try {
          return await actionFn();
        } catch (healedError) {
          console.log(`Healed selector also failed: "${result.newSelector}"`);
          const selectorType = detectSelectorType(result.newSelector);
          
          saveHealingResult({
            file,
            line,
            originalSelector: selector,
            newSelector: result.newSelector,
            selectorType: selectorType,
            status: 'failed',
            timestamp: new Date().toISOString()
          });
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
          selectorType: selectorType,
          status: 'failed',
          timestamp: new Date().toISOString()
        });
      }
      throw error;
    };

    if (originalClick) {
      locator.click = async function(clickOptions?: any) {
        const actionOptions = { ...clickOptions, timeout: clickOptions?.timeout ?? DEFAULT_ACTION_TIMEOUT };
        try {
          return await originalClick(actionOptions);
        } catch (error) {
          if (await elementExists(locator)) throw error;

          const cached = globalHealingCache.get(healingCacheKey(selector, 'click'));
          if (cached) {
            console.log(`Using cached healing: ${selector} → ${cached.newSelector}`);
            if (cached.success) {
              return await originalLocator(cached.newSelector).click(actionOptions);
            } else {
              throw error;
            }
          }
          
          console.log(`Click failed on "${selector}", attempting AI healing...`);
          const result = await healer.healSelector(page, selector, 'click');
          return await healAndRetry('click', error, result, () =>
            originalLocator(result.newSelector!).click(actionOptions)
          );
        }
      };
    }

    if (originalFill) {
      locator.fill = async function(value: string, fillOptions?: any) {
        const actionOptions = { ...fillOptions, timeout: fillOptions?.timeout ?? DEFAULT_ACTION_TIMEOUT };
        try {
          return await originalFill(value, actionOptions);
        } catch (error) {
          if (await elementExists(locator)) throw error;

          const cached = globalHealingCache.get(healingCacheKey(selector, 'fill'));
          if (cached) {
            console.log(`Using cached healing: ${selector} → ${cached.newSelector}`);
            if (cached.success) {
              return await originalLocator(cached.newSelector).fill(value, actionOptions);
            } else {
              throw error;
            }
          }
          
          console.log(`Fill failed on "${selector}", attempting AI healing...`);
          const result = await healer.healSelector(page, selector, 'fill');
          return await healAndRetry('fill', error, result, () =>
            originalLocator(result.newSelector!).fill(value, actionOptions)
          );
        }
      };
    }

    return locator;
  };
}