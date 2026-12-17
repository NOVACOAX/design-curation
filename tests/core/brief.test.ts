import { expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { originalVideo, renderBrief } from '../../src/core/brief.ts';
import { applyAnalysis } from '../../src/core/analysis.ts';
import type { Ref } from '../../src/core/refStore.ts';
import { minimalRef, motionRef, photoAnalysis, webAnalysis } from '../helpers.ts';
import type { Analysis } from '../../src/core/schema.ts';

function webRef(id: number, title: string, overrides: Partial<Analysis> = {}): Ref {
  const fm = applyAnalysis(minimalRef({ id, title, slug: title.toLowerCase() }), webAnalysis(overrides), 'warm-editorial-ui');
  return { fm, dir: `/library/refs/000${id}-${title.toLowerCase()}` };
}

test('brief for one ref has the breakdown without a combined section', () => {
  const md = renderBrief([webRef(1, 'Stillpage')], 'brief');
  expect(md).toMatch('# Stillpage');
  expect(md).toMatch('#F3EEE6');
  expect(md).toMatch('ground');
  expect(md).toMatch('Instrument Serif');
  expect(md).toMatch('12-column grid');
  expect(md).toMatch('Hero lines rise 14px');
  expect(md).toMatch('Carry over');
  expect(md).not.toMatch('Combined direction');
});

test('brief for two refs has both titles and a combined direction', () => {
  const a = webRef(1, 'Stillpage');
  const b = webRef(2, 'Castle', {
    direction_web_app: {
      carry_over: ['Single 12-column grid with 96px outer margins', 'Hairline 1px #CFC6B8 rules'],
      adapt: ['Use two weights only'],
      avoid: ['Drop shadows heavier than 0 8px 24px at 8% black', 'Gradients'],
    },
  });
  const md = renderBrief([a, b], 'brief');
  expect(md).toMatch('## Stillpage');
  expect(md).toMatch('## Castle');
  expect(md).toMatch('Combined direction');
  const combined = md.slice(md.indexOf('Combined direction'));
  expect(combined.match(/Single 12-column grid/g)).toHaveLength(1);
  expect(combined).toMatch('Hairline 1px #CFC6B8 rules');
  expect(combined.match(/Drop shadows heavier/g)).toHaveLength(1);
  expect(combined).toMatch('Gradients');
});

test('brief names the page an upload was found on, not the file', () => {
  const fm = minimalRef({
    source: { kind: 'upload', platform: 'upload', file_name: 'IMG_0001.png', page_url: 'https://site.test/work' },
  });
  const md = renderBrief([{ fm, dir: '/x' }], 'brief');
  expect(md).toContain('https://site.test/work');
  expect(md).not.toContain('IMG_0001.png');
});

test('brief includes tool settings and marks estimates', () => {
  const fm = applyAnalysis(minimalRef({ category: 'photography', title: 'Shot' }), photoAnalysis(), 'warm-film-light');
  const md = renderBrief([{ fm, dir: '/x' }], 'brief');
  expect(md).toMatch('Highlights2012');
  expect(md).toMatch('-40');
  expect(md).toMatch('Dodge the window edge');
  expect(md).toMatch('#D9A66C (est.)');
});

test('style-guide brief uses the Motion Graphics outline', () => {
  const md = renderBrief([motionRef()], 'style-guide');
  expect(md).toMatch('## 1. The look in one line');
  expect(md).toMatch('| Role | Reference (measured) | Your brand (fill in) |');
  expect(md).toMatch('## 2. Palette (hex)');
  for (const h of ['## 3. Type', '## 4. Shot lengths & rhythm', '## 5. Transitions', '## 6. Movement', '## 7. Holds', '## 8. Accent rules', '## 9. Never do', '## 10. Output', '## 11. Sound']) {
    expect(md).toMatch(h);
  }
  expect(md).toMatch('#F5F1EC');
  expect(md).toMatch('Cut map 2.4s');
  expect(md).toMatch('1920x1080, 30fps, 33s');
  expect(md).toMatch('pause.mp4');
});

test('style-guide on a non-motion ref throws', () => {
  expect(() => renderBrief([webRef(1, 'Stillpage')], 'style-guide')).toThrow(/Motion Graphics/);
});

test('style-guide finds a downloaded source/video.mp4 when file_name is not set', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-brief-'));
  try {
    fs.mkdirSync(path.join(dir, 'source'));
    fs.writeFileSync(path.join(dir, 'source', 'video.mp4'), '');
    const base = motionRef();
    const ref = { fm: { ...base.fm, source: { kind: 'link' as const, platform: 'youtube' as const, url: 'https://youtu.be/x' } }, dir };
    const md = renderBrief([ref], 'style-guide');
    expect(md).toContain(`**Original video:** ref #${ref.fm.id} \`${ref.fm.slug}\`. Call \`get_ref\` for a download link.`);
    expect(md).not.toContain(dir);
    const none = { ...ref, dir: path.join(dir, 'missing') };
    expect(renderBrief([none], 'style-guide')).not.toMatch('Original video');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('style-guide uses the named file_name when it exists, else falls back to video.*', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-brief-'));
  try {
    fs.mkdirSync(path.join(dir, 'source'));
    fs.writeFileSync(path.join(dir, 'source', 'pause.mp4'), '');
    fs.writeFileSync(path.join(dir, 'source', 'video.mp4'), '');
    const ref = { ...motionRef(), dir };
    expect(originalVideo(ref.fm, dir)).toBe(path.join(dir, 'source', 'pause.mp4'));
    expect(renderBrief([ref], 'style-guide')).toContain('**Original video:** ref #');
    expect(renderBrief([ref], 'style-guide')).not.toContain(dir);
    fs.rmSync(path.join(dir, 'source', 'pause.mp4'));
    expect(originalVideo(ref.fm, dir)).toBe(path.join(dir, 'source', 'video.mp4'));
    expect(renderBrief([ref], 'style-guide')).toContain('**Original video:** ref #');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('brief and style guide point to the recipe only when the ref has one', () => {
  const recipe = { made_with: ['remotion'], updated: '2026-12-11T00:00:00.000Z' };
  const withRecipe = motionRef({ recipe });
  expect(renderBrief([withRecipe], 'brief')).toContain('Full recipe: call get_ref with "7"');
  expect(renderBrief([withRecipe], 'style-guide')).toContain('Full recipe: call get_ref with "7"');
  expect(renderBrief([motionRef()], 'brief')).not.toContain('Full recipe');
  expect(renderBrief([motionRef()], 'style-guide')).not.toContain('Full recipe');
});
