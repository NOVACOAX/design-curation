import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { CATEGORY_LABELS, SECTION_SPECS } from './categories.ts';
import type { Ref } from './refStore.ts';
import type { PaletteEntry, RefFrontMatter } from './schema.ts';

const EST = ' (est.)';

function cell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function table(header: string[], rows: string[][]): string[] {
  return [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rows.map(row => `| ${row.map(cell).join(' | ')} |`),
  ];
}

function bullets(items: string[]): string[] {
  return items.map(item => `- ${item}`);
}

function humanise(key: string): string {
  const words = key.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function hexLabel(p: PaletteEntry): string {
  return p.hex + (p.confidence === 'estimated' ? EST : '');
}

function fontLines(fm: RefFrontMatter): string[] {
  return fm.fonts.map(f => {
    const name = f.name + (f.confidence === 'estimated' ? EST : '');
    const detail = [f.role, f.size_hint].filter(Boolean).join(', ');
    return detail ? `${name}: ${detail}` : name;
  });
}

/** One line telling an agent where the full recipe is, for refs that have one. */
function recipeLine(fm: RefFrontMatter): string | null {
  if (!fm.recipe) return null;
  return `Full recipe: call get_ref with "${fm.id}" for the whole guide and its code (made with ${fm.recipe.made_with.join(', ')}).`;
}

function sourceLine(fm: RefFrontMatter): string {
  const s = fm.source;
  const where = s.url ?? s.original_post ?? s.page_url ?? s.file_name ?? 'uploaded file';
  return `${s.platform}, ${where}${s.author ? `, by ${s.author}` : ''}`;
}

/** Remove repeats, ignoring case and surrounding space; the first wording wins. */
function unique(items: string[]): string[] {
  const seen = new Set<string>();
  return items.filter(item => {
    const key = item.trim().toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** One ref as a block; `level` is the heading depth of the ref's own title. */
function refBlock(ref: Ref, level: number): string[] {
  const { fm } = ref;
  const h = (depth: number, text: string) => `${'#'.repeat(level + depth)} ${text}`;
  const blocks: string[][] = [];
  const add = (...lines: string[]) => { if (lines.length) blocks.push(lines); };

  add(h(0, fm.title));
  const meta = [`**Category:** ${CATEGORY_LABELS[fm.category]}`, `**Source:** ${sourceLine(fm)}`, `**Ref:** ${fm.id}`];
  if (fm.family) meta.push(`**Family:** ${fm.family}`);
  add(...meta.map(line => `${line}  `));
  if (fm.idea) add(`> ${fm.idea.replace(/\n+/g, ' ')}`);
  const recipe = recipeLine(fm);
  if (recipe) add(recipe);

  if (fm.palette.length) {
    add(h(1, 'Palette'), '', ...table(['Hex', 'Role'], fm.palette.map(p => [hexLabel(p), p.role])));
  }

  const type = [...fontLines(fm), ...(fm.sections.type ?? [])];
  if (type.length) add(h(1, 'Type'), '', ...bullets(type));

  const specs = SECTION_SPECS[fm.category].filter(spec => spec.key !== 'type');
  const known = new Set(SECTION_SPECS[fm.category].map(spec => spec.key));
  const ordered = [
    ...specs.map(spec => ({ key: spec.key, label: spec.label })),
    ...Object.keys(fm.sections).filter(key => !known.has(key)).map(key => ({ key, label: humanise(key) })),
  ];
  for (const { key, label } of ordered) {
    const items = fm.sections[key];
    if (items?.length) add(h(1, label), '', ...bullets(items));
  }

  if (fm.direction_web_app) {
    const d = fm.direction_web_app;
    add(
      h(1, 'Direction'), '',
      '**Carry over**', '', ...bullets(d.carry_over), '',
      '**Adapt**', '', ...bullets(d.adapt), '',
      '**Avoid**', '', ...bullets(d.avoid),
    );
  }

  const tools = fm.tool_settings;
  if (tools) {
    const lines: string[] = [];
    const part = (heading: string, content: string[]) => {
      if (lines.length) lines.push('');
      lines.push(`**${heading}**`, '', ...content);
    };
    if (tools.lightroom && Object.keys(tools.lightroom).length) {
      part('Lightroom (estimated)', table(['Setting', 'Value'], Object.entries(tools.lightroom).map(([k, v]) => [k, String(v)])));
    }
    if (tools.photoshop?.length) part('Photoshop', bullets(tools.photoshop));
    if (tools.davinci?.length) part('DaVinci (estimated)', bullets(tools.davinci));
    if (lines.length) add(h(1, 'Tool settings'), '', ...lines);
  }

  return blocks.map(block => block.join('\n'));
}

function combinedDirection(refs: Ref[]): string[] {
  const directions = refs.flatMap(({ fm }) => (fm.direction_web_app ? [fm.direction_web_app] : []));
  const carry = unique(directions.flatMap(d => d.carry_over));
  const avoid = unique(directions.flatMap(d => d.avoid));
  if (!carry.length && !avoid.length) return [];
  return [
    '## Combined direction',
    '',
    ...(carry.length ? ['**Carry over**', '', ...bullets(carry), ''] : []),
    ...(avoid.length ? ['**Avoid**', '', ...bullets(avoid)] : []),
  ];
}

function brief(refs: Ref[]): string {
  if (refs.length === 1) return refBlock(refs[0]!, 1).join('\n\n') + '\n';
  const parts = ['# Design brief', ...refs.flatMap(ref => refBlock(ref, 2))];
  const combined = combinedDirection(refs);
  if (combined.length) parts.push(combined.join('\n'));
  return parts.join('\n\n') + '\n';
}

/** The ref's own named file if present, else the first downloaded `source/video.*` (mp4, mov, webm). */
export function originalVideo(fm: RefFrontMatter, dir: string): string | undefined {
  const sourceDir = path.join(dir, 'source');
  if (fm.source.file_name && existsSync(path.join(sourceDir, fm.source.file_name))) {
    return path.join(sourceDir, fm.source.file_name);
  }
  try {
    const found = readdirSync(sourceDir).sort().find(name => /^video\.(mp4|mov|webm)$/i.test(name));
    return found ? path.join(sourceDir, found) : undefined;
  } catch {
    return undefined;
  }
}

/** Motion Graphics style-guide outline, reference values only; the brand column is left for the project. */
function styleGuide({ fm, dir }: Ref): string {
  const s = fm.sections;
  const list = (key: string, extra: string[] = []): string[] => {
    const items = [...extra, ...(s[key] ?? [])];
    return items.length ? bullets(items) : ['_Not recorded for this ref._'];
  };
  const lines: string[] = [`# Style guide: ${fm.title}`, ''];
  lines.push(
    `The grammar comes from the reference "${fm.title}" (${sourceLine(fm)}). These are reference values only. ` +
    'Fill in the right-hand column with your own brand, and take how the reference moves, never what it shows.',
    '',
  );
  const video = originalVideo(fm, dir);
  if (video) lines.push(`**Original video:** ref #${fm.id} \`${fm.slug}\`. Call \`get_ref\` for a download link.`, '');
  const recipe = recipeLine(fm);
  if (recipe) lines.push(recipe, '');
  lines.push('---', '');
  lines.push('## 1. The look in one line', '', ...(fm.idea ? [fm.idea, ''] : []), ...(s.look?.length ? [...bullets(s.look), ''] : []));
  lines.push('## 2. Palette (hex)', '');
  lines.push(...(fm.palette.length
    ? table(['Role', 'Reference (measured)', 'Your brand (fill in)'], fm.palette.map(p => [p.role, hexLabel(p), '']))
    : ['_Not recorded for this ref._']));
  lines.push('', '## 3. Type', '', ...list('type', fontLines(fm)), '');
  lines.push('## 4. Shot lengths & rhythm', '', ...list('rhythm'), '');
  lines.push('## 5. Transitions', '', ...list('transitions'), '');
  lines.push('## 6. Movement', '', ...list('movement'), '');
  lines.push('## 7. Holds', '', ...list('holds'), '');
  lines.push('## 8. Accent rules', '', ...list('accent_rules'), '');
  lines.push('## 9. Never do', '', ...list('never_do'), '');
  lines.push('## 10. Output', '', ...list('output'), '');
  lines.push('## 11. Sound', '', ...list('sound'));
  return lines.join('\n') + '\n';
}

export function renderBrief(refs: Ref[], format: 'brief' | 'style-guide'): string {
  if (!refs.length) throw new Error('renderBrief needs at least one ref');
  if (format === 'brief') return brief(refs);
  if (refs.some(ref => ref.fm.category !== 'motion')) throw new Error('style-guide format is for Motion Graphics refs');
  return refs.map(styleGuide).join('\n---\n\n');
}
