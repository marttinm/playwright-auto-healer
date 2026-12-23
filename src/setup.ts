import { instrumentPage } from './instrument';
import { HealerConfig } from './types';
import { resolveConfig, getMissingApiKey } from './config';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { config } from 'dotenv';

config();

export function setupAutoHealing(page: any, config?: Partial<HealerConfig>): void {
  const fullConfig = resolveConfig(config);

  const missingKey = getMissingApiKey(fullConfig);
  if (missingKey) {
    console.warn(`${missingKey} not found. Set AI_PROVIDER=ollama to use local Ollama instead.`);
    return;
  }

  instrumentPage(page, fullConfig);
}

export function getHealingResults(): Array<{
  file: string;
  line: number;
  originalSelector: string;
  newSelector?: string;
  status: 'healed' | 'failed';
  timestamp: string;
}> {
  const tempFilePath = join(process.cwd(), '.playwright-healer', 'temp', 'healing-results.json');
  
  if (existsSync(tempFilePath)) {
    try {
      const content = readFileSync(tempFilePath, 'utf-8');
      return JSON.parse(content);
    } catch (e) {
      return [];
    }
  }
  
  return [];
}