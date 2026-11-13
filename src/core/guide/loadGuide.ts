import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Category } from '../categories.ts';

/** The shared writing rules followed by the category's breakdown template. Read from disk on each call. */
export async function loadGuide(category: Category): Promise<string> {
  const [guide, template] = await Promise.all([
    readFile(path.join(import.meta.dirname, 'analysis-guide.md'), 'utf8'),
    readFile(path.join(import.meta.dirname, 'templates', `${category}.md`), 'utf8'),
  ]);
  return `${guide.trimEnd()}\n\n${template.trimEnd()}\n`;
}
