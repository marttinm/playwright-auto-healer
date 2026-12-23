export interface HealerConfig {
  aiProvider?: 'gemini' | 'ollama' | 'anthropic';
  apiKey?: string;
  ollamaModel?: string;
  ollamaBaseUrl?: string;
  anthropicModel?: string;
  createPR?: boolean;
  projectPath?: string;
  maxRetries?: number;
}

/** The Playwright action that failed. It tells the AI what kind of element to look for. */
export type HealAction = 'click' | 'fill' | 'type' | 'waitFor';

export interface HealingResult {
  success: boolean;
  originalSelector: string;
  newSelector?: string;
  error?: string;
  suggestion?: string; // User-friendly suggestion for updating their code
}