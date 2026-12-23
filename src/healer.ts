// Using generic types to avoid Playwright version conflicts
type PlaywrightPage = any;
type PlaywrightLocator = any;
import { HealerConfig, HealingResult } from './types';
import { resolveConfig, getMissingApiKey } from './config';
import { AIProvider } from './ai-provider';
import { DOMManager } from './dom-manager';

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

  async healSelector(page: PlaywrightPage, selector: string): Promise<HealingResult> {
    try {
      const cached = this.healingCache.get(selector);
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
        historicalDOM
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
        this.healingCache.set(selector, result);
        
        return result;
      } catch {
        const result: HealingResult = {
          success: false,
          originalSelector: selector,
          newSelector,
          error: 'Suggested selector also failed'
        };
        
        // Cache failed healing to avoid retrying
        this.healingCache.set(selector, result);
        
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