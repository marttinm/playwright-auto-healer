type PlaywrightPage = any;
import { AutoHealer, elementExists, healingCacheKey } from './healer';
import { HealAction, HealerConfig } from './types';
import { recordHealing } from './results';

// Short enough to leave time for healing within the test's own timeout
const DEFAULT_ACTION_TIMEOUT = 5000;

const globalHealingCache = new Map<string, { newSelector: string; success: boolean }>();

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
        
        // Record first: a cached healing is reused without recording it again
        recordHealing(selector, result.newSelector, 'healed');
        globalHealingCache.set(healingCacheKey(selector, action), { newSelector: result.newSelector, success: true });

        try {
          return await actionFn();
        } catch (healedError) {
          console.log(`Healed selector also failed: "${result.newSelector}"`);
          recordHealing(selector, result.newSelector, 'failed');
        }
      } else {
        console.log(`Healing failed: ${result.error || 'No suggestion'}`);
        recordHealing(selector, result.newSelector, 'failed');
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