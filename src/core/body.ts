import { CATEGORY_LABELS, SECTION_SPECS } from './categories.ts';
import type { RefFrontMatter } from './schema.ts';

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

/** Render the readable breakdown. The body is always generated from the front matter. */
export function renderBody(fm: RefFrontMatter): string {
  const blocks: string[][] = [];
  const add = (...lines: string[]) => { if (lines.length) blocks.push(lines); };

  add(`# ${fm.title}`);
  if (fm.idea) add(`> ${fm.idea.replace(/\n+/g, ' ')}`);

  const meta = [`**Category:** ${CATEGORY_LABELS[fm.category]}`];
  if (fm.family) meta.push(`**Family:** ${fm.family}`);
  if (fm.tags.length) meta.push(`**Tags:** ${fm.tags.join(', ')}`);
  add(...meta.map(line => `${line}  `));

  if (fm.palette.length) {
    add('## Palette', '', ...table(
      ['Hex', 'Role'],
      fm.palette.map(p => [p.hex + (p.confidence === 'estimated' ? EST : ''), p.role]),
    ));
  }

  if (fm.fonts.length) {
    add('## Fonts', '', ...bullets(fm.fonts.map(f => {
      const name = f.name + (f.confidence === 'estimated' ? EST : '');
      const detail = [f.role, f.size_hint].filter(Boolean).join(', ');
      return detail ? `${name}: ${detail}` : name;
    })));
  }

  const specs = SECTION_SPECS[fm.category];
  const known = new Set(specs.map(spec => spec.key));
  const ordered = [
    ...specs.map(spec => ({ key: spec.key, label: spec.label })),
    ...Object.keys(fm.sections).filter(key => !known.has(key)).map(key => ({ key, label: humanise(key) })),
  ];
  for (const { key, label } of ordered) {
    const items = fm.sections[key];
    if (items?.length) add(`## ${label}`, '', ...bullets(items));
  }

  if (fm.direction_web_app) {
    const d = fm.direction_web_app;
    add(
      '## Direction for web/app', '',
      '### Carry over', '', ...bullets(d.carry_over), '',
      '### Adapt', '', ...bullets(d.adapt), '',
      '### Avoid', '', ...bullets(d.avoid),
    );
  }

  const tools = fm.tool_settings;
  if (tools) {
    const lines: string[] = [];
    const section = (heading: string, content: string[]) => {
      if (lines.length) lines.push('');
      lines.push(`### ${heading}`, '', ...content);
    };
    if (tools.lightroom && Object.keys(tools.lightroom).length) {
      section('Lightroom (estimated)', table(
        ['Setting', 'Value'],
        Object.entries(tools.lightroom).map(([k, v]) => [k, String(v)]),
      ));
    }
    if (tools.photoshop?.length) section('Photoshop', bullets(tools.photoshop));
    if (tools.davinci?.length) section('DaVinci (estimated)', bullets(tools.davinci));
    if (lines.length) add('## Tool settings', '', ...lines);
  }

  const notes: string[] = [];
  if (fm.analysis_notes) notes.push(fm.analysis_notes);
  if (fm.user_notes) notes.push(`**Your notes:** ${fm.user_notes}`);
  if (notes.length) add('## Notes', '', notes.join('\n\n'));

  const s = fm.source;
  const source = [`Platform: ${s.platform} (${s.kind})`];
  if (s.url) source.push(`URL: ${s.url}`);
  if (s.original_post) source.push(`Original post: ${s.original_post}`);
  if (s.page_url) source.push(`Found on: ${s.page_url}`);
  if (s.author) source.push(`Author: ${s.author}`);
  if (s.file_name) source.push(`File: ${s.file_name}`);
  add('## Source', '', ...bullets(source));

  if (fm.items?.length) {
    const items = fm.items.map(item => {
      const where = item.source.url ?? item.source.file_name ?? item.source.platform;
      const parts = [`${item.n}. ${item.title ? `${item.title}: ` : ''}${where}`];
      if (item.source.page_url) parts.push(`found on ${item.source.page_url}`);
      if (item.note) parts.push(`note: ${item.note}`);
      return parts.join(' · ');
    });
    add(`## More in this ref (${fm.items.length + 1} items, files in items/<n>/)`, '', ...items);
  }

  if (fm.recipe) {
    const r = fm.recipe;
    const lines = ['Guide: recipe/guide.md', 'Code: recipe/code/ and recipe/code.zip, where attached', `Made with: ${r.made_with.join(', ')}`];
    if (r.credit) lines.push(`Credit: ${r.credit}`);
    if (r.licence) lines.push(`Licence: ${r.licence}`);
    if (r.upstream) lines.push(`Upstream: ${r.upstream}`);
    add('## Recipe', '', ...bullets(lines));
  }

  return blocks.map(block => block.join('\n')).join('\n\n') + '\n';
}
