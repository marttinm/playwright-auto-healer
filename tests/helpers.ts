const HEALER_ENV_VARS = [
  'AI_PROVIDER',
  'GEMINI_API_KEY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_MODEL',
  'OLLAMA_MODEL',
  'OLLAMA_BASE_URL',
];

/** Keeps the developer's own .env from leaking into the tests. */
export function clearHealerEnv(): void {
  for (const name of HEALER_ENV_VARS) delete process.env[name];
}
