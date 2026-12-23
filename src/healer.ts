// Using generic types to avoid Playwright version conflicts
type PlaywrightPage = any;
type PlaywrightLocator = any;
import { HealAction, HealerConfig, HealingResult } from './types';
import { resolveConfig, getMissingApiKey } from './config';
import { AIProvider } from './ai-provider';
import { DOMManager } from './dom-manager';

/**
 * True when the locator matches something on the page. If it does, the selector is fine and
 * the failure has another cause (disabled, covered, hidden...) that healing would only mask.
 */
export async function elementExists(locator: PlaywrightLocator): Promise<boolean> {
  try {
    return (await locator.count()) > 0;
  } catch {
    return false; // e.g. invalid selector syntax
  }
}

/** Healings are cached per action: the right element for a click may be wrong for a fill. */
export function healingCacheKey(selector: string, action?: HealAction): string {
  return `${action ?? ''}:${selector}`;
}

/** Why the suggested element cannot be the right one, or undefined if it looks valid. */
async function findSuggestionProblem(locator: PlaywrightLocator, action?: HealAction): Promise<string | undefined> {
  const count = await locator.count();
  if (count !== 1) return `Suggested selector matches ${count} elements instead of one`;

  if (action === 'fill' || action === 'type') {
    const acceptsText = await locator.evaluate((element: any, action: HealAction) => {
      // Same rules as Playwright: fill goes from a label, or plain content inside it, to the
      // label's control. type only focuses the element, which works for the label itself.
      const isControl = element.isContentEditable || element.matches(
        'a, input, textarea, button, select, [role=link], [role=button], [role=checkbox], [role=radio]'
      );
      const label = action === 'fill' ? element.closest('label') : element.matches('label') && element;
      const target = (!isControl && label && label.control) || element;
      const nonTextInputs = ['button', 'checkbox', 'file', 'hidden', 'image', 'radio', 'reset', 'submit'];
      const isTextField = target.tagName === 'TEXTAREA' ||
        (target.tagName === 'INPUT' && !nonTextInputs.includes(target.type));
      if (action === 'fill') return isTextField || target.isContentEditable;

      // fill waits for the field to become editable and fails if it never does. type does not:
      // it silently enters nothing unless the element can take focus and text right now.
      if (isTextField) return !target.readOnly && !target.matches(':disabled');
      return target.isContentEditable && !target.parentElement?.isContentEditable;
    }, action, { timeout: 2000 });
    if (!acceptsText) return `Suggested element does not accept text, so it cannot be used for a ${action}`;
  }
  return undefined;
}

export class AutoHealer {
  private aiProvider: AIProvider;
  private domManager: DOMManager;
  private config: Required<HealerConfig>;
  private healingCache: Map<string, HealingResult> = new Map();

  constructor(config: HealerConfig) {
    this.config = resolveConfig(config);
    const provider = this.config.aiProvider;

    console.log(`Using AI Provider: ${provider}`);

    const missingKey = getMissingApiKey(this.config);
    if (missingKey) {
      throw new Error(`${missingKey} is required when using the ${provider} provider. Set AI_PROVIDER=ollama to use local Ollama instead.`);
    }

    this.aiProvider = new AIProvider(
      provider,
      this.config.apiKey,
      this.config.ollamaModel,
      this.config.ollamaBaseUrl,
      this.config.anthropicModel
    );
    this.domManager = new DOMManager(this.config.projectPath);
  }

  async healSelector(page: PlaywrightPage, selector: string, action?: HealAction): Promise<HealingResult> {
    try {
      if (await elementExists(page.locator(selector))) {
        return {
          success: false,
          originalSelector: selector,
          error: 'Element exists on the page, so the selector is not broken'
        };
      }

      const cacheKey = healingCacheKey(selector, action);
      const cached = this.healingCache.get(cacheKey);
      if (cached) {
        console.log(`Using cached healing: ${selector} → ${cached.newSelector}`);
        return cached;
      }

      console.log(`Auto-healing selector: ${selector}`);

      const currentDOM = await this.domManager.getCurrentDOM(page);
      const historicalDOM = await this.domManager.getHistoricalDOM(selector);

      const newSelector = await this.aiProvider.suggestSelector(
        selector,
        currentDOM,
        historicalDOM,
        action
      );

      if (!newSelector) {
        return {
          success: false,
          originalSelector: selector,
          error: 'AI could not suggest a new selector'
        };
      }

      // Test the new selector
      try {
        const locator = page.locator(newSelector);
        await locator.first().waitFor({ timeout: 2000 });

        const problem = await findSuggestionProblem(locator, action);
        if (problem) {
          const rejected: HealingResult = {
            success: false,
            originalSelector: selector,
            newSelector,
            error: problem
          };
          this.healingCache.set(cacheKey, rejected);
          return rejected;
        }

        // Save successful DOM for future reference
        await this.domManager.saveDOM(selector, currentDOM);
        
        console.log(`Healed selector: ${selector} → ${newSelector}`);
        console.log(`Consider updating your test with the new selector: ${newSelector}`);
        
        const result: HealingResult = {
          success: true,
          originalSelector: selector,
          newSelector,
          suggestion: `Replace '${selector}' with '${newSelector}' in your test file`
        };
        
        // Cache successful healing
        this.healingCache.set(cacheKey, result);
        
        return result;
      } catch {
        const result: HealingResult = {
          success: false,
          originalSelector: selector,
          newSelector,
          error: 'Suggested selector also failed'
        };
        
        // Cache failed healing to avoid retrying
        this.healingCache.set(cacheKey, result);
        
        return result;
      }
    } catch (error) {
      return {
        success: false,
        originalSelector: selector,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }
}