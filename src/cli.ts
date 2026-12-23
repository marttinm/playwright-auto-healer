#!/usr/bin/env node

import { config } from 'dotenv';
import { spawn } from 'child_process';
import { writeFileSync, mkdirSync, existsSync } from 'fs';
import { join } from 'path';
import { resolveConfig, getMissingApiKey } from './config';
import { HealingRecord, clearHealingRecords, getResultsFile, loadHealingRecords } from './results';

config({ path: process.cwd() + '/.env' });

export interface ScanOptions {
  command: string[];
  /** Exit with an error if any selector had to be healed. */
  strict: boolean;
}

class PlaywrightHealerCLI {
  private outputDir = '.playwright-healer/recommendations';

  /** Runs the tests, writes the reports and returns the exit code. */
  async run({ command, strict }: ScanOptions): Promise<number> {
    console.log('Starting Playwright Auto-Healer...\n');

    // Set only when another scan started this one: its results so far must survive
    if (!process.env.PLAYWRIGHT_HEALER_RESULTS_FILE) clearHealingRecords();
    this.ensureOutputDirectory();

    const testsExitCode = await this.runTests(command);

    let results: HealingRecord[] = [];
    let resultsAreReliable = true;
    try {
      results = loadHealingRecords();
    } catch (error) {
      resultsAreReliable = false;
      console.error(`\nCould not read the healing results: ${error instanceof Error ? error.message : error}`);
    }

    this.generateReport(results);
    console.log(`\nReports saved to ${this.outputDir}/`);

    if (!strict) return testsExitCode;

    const healed = results.filter(r => r.status === 'healed');
    if (healed.length > 0) {
      console.error('\nStrict mode: these selectors are broken and had to be healed. Check each suggestion before using it:');
      const lines = healed.map(r => `  ${r.file}:${r.line}  ${r.originalSelector} -> ${r.newSelector}`);
      new Set(lines).forEach(line => console.error(line));
    }
    return testsExitCode || (healed.length > 0 || !resultsAreReliable ? 1 : 0);
  }

  private runTests(command: string[]): Promise<number> {
    return new Promise((resolve, reject) => {
      const playwrightProcess = spawn(command[0], command.slice(1), {
        stdio: 'inherit',
        env: {
          ...process.env,
          PLAYWRIGHT_HEALER_ACTIVE: 'true',
          PLAYWRIGHT_HEALER_RESULTS_FILE: getResultsFile()
        },
        shell: true
      });
      playwrightProcess.on('error', reject);
      // The code is null when a signal ended the process: that is not a success
      playwrightProcess.on('close', code => resolve(code ?? 1));
    });
  }

  private ensureOutputDirectory(): void {
    if (!existsSync(this.outputDir)) {
      mkdirSync(this.outputDir, { recursive: true });
    }
  }

  private generateReport(results: HealingRecord[]): void {
    const healed = results.filter(r => r.status === 'healed');
    const failed = results.filter(r => r.status === 'failed');

    const report = {
      timestamp: new Date().toISOString(),
      stats: {
        total: results.length,
        healed: healed.length,
        failed: failed.length
      },
      results: results
    };

    // Save JSON report
    writeFileSync(
      join(this.outputDir, 'selector-recommendations.json'),
      JSON.stringify(report, null, 2)
    );

    // Save Markdown report
    writeFileSync(
      join(this.outputDir, 'healing-report.md'),
      this.generateMarkdown(healed, failed)
    );

    if (healed.length > 0) {
      console.log(`\nSuccessfully healed ${healed.length} selector(s)!`);
    } else if (results.length > 0) {
      console.log(`\n${results.length} selector(s) failed to heal. Check the report for details.`);
    } else {
      console.log('\nNo broken selectors detected.');
    }
  }

  private generateMarkdown(healed: HealingRecord[], failed: HealingRecord[]): string {
    // Deduplicate results by file+line+originalSelector only (keep first occurrence)
    const dedupeHealed = Array.from(
      new Map(healed.map(r => [`${r.file}:${r.line}:${r.originalSelector}`, r])).values()
    );
    const dedupeFailed = Array.from(
      new Map(failed.map(r => [`${r.file}:${r.line}:${r.originalSelector}`, r])).values()
    );

    let md = `# Playwright Auto-Healer Report\n\nGenerated: ${new Date().toISOString()}\n\n`;
    md += `## Summary\n\n`;
    md += `- **Total**: ${dedupeHealed.length + dedupeFailed.length}\n`;
    md += `- **Healed**: ${dedupeHealed.length}\n`;
    md += `- **Failed**: ${dedupeFailed.length}\n\n`;

    if (dedupeHealed.length > 0) {
      md += `## Successfully Healed\n\n`;
      
      // Group by file and sort by line number
      const byFile = new Map<string, HealingRecord[]>();
      dedupeHealed.forEach(r => {
        const file = r.file || 'unknown';
        if (!byFile.has(file)) byFile.set(file, []);
        byFile.get(file)!.push(r);
      });

      // Sort each file's results by line number
      byFile.forEach(results => results.sort((a, b) => a.line - b.line));

      // Generate markdown grouped by file
      let counter = 1;
      byFile.forEach((results, file) => {
        md += `### ${file}\n\n`;
        results.forEach(r => {
          md += `#### ${counter}. Line ${r.line}: \`${r.originalSelector}\` → \`${r.newSelector}\`\n\n`;
          md += `\`\`\`typescript\n`;
          md += `// Before\nawait page.locator('${r.originalSelector}').click();\n\n`;
          md += `// After\nawait page.locator('${r.newSelector}').click();\n`;
          md += `\`\`\`\n\n`;
          counter++;
        });
      });
    }

    if (dedupeFailed.length > 0) {
      md += `## Failed to Heal\n\n`;
      
      // Group by file and sort by line number
      const byFile = new Map<string, HealingRecord[]>();
      dedupeFailed.forEach(r => {
        const file = r.file || 'unknown';
        if (!byFile.has(file)) byFile.set(file, []);
        byFile.get(file)!.push(r);
      });

      // Sort each file's results by line number
      byFile.forEach(results => results.sort((a, b) => a.line - b.line));

      // Generate markdown grouped by file
      let counter = 1;
      byFile.forEach((results, file) => {
        md += `### ${file}\n\n`;
        results.forEach(r => {
          md += `#### ${counter}. Line ${r.line}: \`${r.originalSelector}\`\n\n`;
          md += `Manual inspection required.\n\n`;
          counter++;
        });
      });
    }

    md += `## Next Steps\n\n`;
    md += `\`\`\`bash\n`;
    md += `# Update your tests with healed selectors, then re-run\n`;
    md += `npx playwright-auto-healer scan "npx playwright test"\n`;
    md += `\`\`\`\n`;

    return md;
  }
}

export function runScan(options: ScanOptions): Promise<number> {
  return new PlaywrightHealerCLI().run(options);
}

export function parseArgs(): ScanOptions {
  const args = process.argv.slice(2);
  
  if (args.length === 0 || args[0] !== 'scan') {
    console.error('Usage: playwright-auto-healer scan [--strict] [command]');
    console.error('Example: playwright-auto-healer scan "npx playwright test"');
    console.error('  --strict  exit with an error if any selector had to be healed (for CI)');
    process.exit(1);
  }

  const missingKey = getMissingApiKey(resolveConfig());
  if (missingKey) {
    console.error(`Error: ${missingKey} not found in environment`);
    console.error(`Create a .env file with: ${missingKey}=your_key_here`);
    process.exit(1);
  }

  const strict = args[1] === '--strict';
  if (args.includes('--strict', 2)) {
    console.error('Error: --strict must go right after "scan", before the test command');
    process.exit(1);
  }
  const command = args.slice(strict ? 2 : 1).join(' ') || 'npx playwright test';
  return { command: command.split(' '), strict };
}

async function main(): Promise<void> {
  process.exit(await runScan(parseArgs()));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
