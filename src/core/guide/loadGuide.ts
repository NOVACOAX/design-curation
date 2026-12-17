import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Category } from '../categories.ts';

/**
 * The shared writing rules followed by the category's breakdown template and, for Videography, how to
 * write its script-to-export recipe. Read from disk on each call.
 */
export async function loadGuide(category: Category): Promise<string> {
  const files = ['analysis-guide.md', path.join('templates', `${category}.md`)];
  if (category === 'videography') files.push('video-recipe.md');
  const parts = await Promise.all(files.map(file => readFile(path.join(import.meta.dirname, file), 'utf8')));
  return `${parts.map(part => part.trimEnd()).join('\n\n')}\n`;
}
