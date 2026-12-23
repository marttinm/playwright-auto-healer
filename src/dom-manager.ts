// Using generic types to avoid Playwright version conflicts
type PlaywrightPage = any;
import { promises as fs } from 'fs';
import path from 'path';

export class DOMManager {
  private logsDir: string;

  constructor(projectPath: string) {
    this.logsDir = path.join(projectPath, '.playwright-healer', 'logs');
  }

  async ensureLogsDir(): Promise<void> {
    try {
      await fs.mkdir(this.logsDir, { recursive: true });
    } catch (error) {
      // Directory already exists
    }
  }

  /** The page's HTML without the content of its form fields, as it is sent to the AI provider and saved. */
  async getCurrentDOM(page: PlaywrightPage): Promise<string> {
    return await page.evaluate(() => {
      const document = (globalThis as any).document;
      // A copy in an inert document: the page does not change and its custom elements do not run again
      const html = document.implementation.createHTMLDocument('').importNode(document.documentElement, true);

      // The value of these types is a label or an option written by the page, not content
      const keepsValue = ['button', 'checkbox', 'image', 'radio', 'reset', 'submit'];

      const removeFieldContent = (root: any) => {
        for (const input of root.querySelectorAll('input[value]')) {
          if (!keepsValue.includes(input.type)) input.removeAttribute('value');
        }
        for (const textarea of root.querySelectorAll('textarea')) textarea.textContent = '';

        // Keep the elements inside editors, which may be what the test looks for, but not their content
        for (const editor of root.querySelectorAll('[contenteditable]:not([contenteditable="false" i])')) {
          for (const element of [editor, ...editor.querySelectorAll('*')]) {
            // A button in a non-editable part belongs to the editor itself, like "Delete block"
            const isControl = element.closest('button') &&
              element.closest('[contenteditable]').matches('[contenteditable="false" i]');
            if (isControl) continue;
            for (const node of [...element.childNodes]) if (node.nodeType === 3) node.remove();
            if (element !== editor) for (const name of ['href', 'src', 'alt', 'title']) element.removeAttribute(name);
          }
        }

        // Selectors do not reach inside templates, but their HTML is part of the page's
        for (const template of root.querySelectorAll('template')) {
          if (template.content) removeFieldContent(template.content); // Missing in SVG and MathML
        }
      };
      removeFieldContent(html);
      return html.outerHTML;
    });
  }

  async getHistoricalDOM(selector: string): Promise<string | undefined> {
    try {
      const filename = this.getSelectorFilename(selector);
      const filePath = path.join(this.logsDir, filename);
      return await fs.readFile(filePath, 'utf-8');
    } catch {
      return undefined;
    }
  }

  async saveDOM(selector: string, dom: string): Promise<void> {
    await this.ensureLogsDir();
    const filename = this.getSelectorFilename(selector);
    const filePath = path.join(this.logsDir, filename);
    await fs.writeFile(filePath, dom);
  }

  private getSelectorFilename(selector: string): string {
    const safe = selector.replace(/[^a-zA-Z0-9]/g, '_').substring(0, 50);
    // Not "_dom.html": versions up to 1.0.5 saved those with the content of the form fields
    return `${safe}_snapshot.html`;
  }
}