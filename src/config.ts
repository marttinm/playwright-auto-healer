import { HealerConfig } from './types';

const API_KEY_ENV_VARS = {
  gemini: 'GEMINI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  ollama: undefined,
} as const;

/** Resolves the final config. Precedence: values passed in code > env vars > defaults. */
export function resolveConfig(config: HealerConfig = {}): Required<HealerConfig> {
  const aiProvider =
    config.aiProvider ?? ((process.env.AI_PROVIDER as HealerConfig['aiProvider']) || 'ollama');
  const keyVar = API_KEY_ENV_VARS[aiProvider];

  return {
    aiProvider,
    apiKey: config.apiKey ?? ((keyVar && process.env[keyVar]) || ''),
    ollamaModel: config.ollamaModel ?? (process.env.OLLAMA_MODEL || 'hhao/qwen2.5-coder-tools:7b'),
    ollamaBaseUrl: config.ollamaBaseUrl ?? (process.env.OLLAMA_BASE_URL || 'http://localhost:11434'),
    anthropicModel: config.anthropicModel ?? (process.env.ANTHROPIC_MODEL || 'claude-3-haiku-20240307'),
    createPR: config.createPR ?? false,
    projectPath: config.projectPath ?? process.cwd(),
    maxRetries: config.maxRetries ?? 1,
  };
}

/** Name of the env var for the API key the provider needs, or undefined if nothing is missing. */
export function getMissingApiKey(config: Required<HealerConfig>): string | undefined {
  return config.apiKey ? undefined : API_KEY_ENV_VARS[config.aiProvider];
}
