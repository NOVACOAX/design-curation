import { afterEach, beforeEach, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  AnalysisValidationError, applyAnalysis, markForReanalysis, saveAnalysis, updateRefBreakdown, validateAnalysis,
} from '../../src/core/analysis.ts';
import { CATEGORIES, CATEGORY_LABELS, LIGHTROOM_KEYS, SECTION_SPECS, TOOL_SETTINGS_FOR } from '../../src/core/categories.ts';
import { loadGuide } from '../../src/core/guide/loadGuide.ts';
import { listFamilies, proposeFamily, readFamily } from '../../src/core/families.ts';
import { createRef, editRef, readRef } from '../../src/core/refStore.ts';
import { minimalRef, photoAnalysis, webAnalysis } from '../helpers.ts';

let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-analysis-'));
  process.env.DC_LIBRARY_DIR = tmp;
});
afterEach(async () => {
  delete process.env.DC_LIBRARY_DIR;
  await fs.rm(tmp, { recursive: true, force: true });
});

function errorsOf(r: ReturnType<typeof validateAnalysis>): string[] {
  if (r.ok) throw new Error('expected validation to fail');
  return r.errors;
}

test('validateAnalysis accepts the fixtures for their categories', () => {
  expect(validateAnalysis('photography', photoAnalysis()).ok).toBe(true);
  expect(validateAnalysis('web', webAnalysis()).ok).toBe(true);
});

test('validateAnalysis names missing sections and bad lightroom keys', () => {
  const r = validateAnalysis('photography', { ...photoAnalysis(), sections: { light: ['x'] }, tool_settings: { lightroom: { Highlights: -40 } } });
  expect(r.ok).toBe(false);
  expect(errorsOf(r)).toEqual(expect.arrayContaining([
    expect.stringMatching(/^sections\.composition/),
    expect.stringMatching(/^tool_settings\.lightroom\.Highlights/),
  ]));
});

test('validateAnalysis uses the documented error wording', () => {
  const noMotion = webAnalysis();
  delete noMotion.sections.motion;
  expect(errorsOf(validateAnalysis('web', noMotion))).toContain('sections.motion: required for web');

  expect(errorsOf(validateAnalysis('photography', { ...photoAnalysis(), tool_settings: { lightroom: { Highlights: -40 } } })))
    .toContain('tool_settings.lightroom.Highlights: unknown Lightroom key');

  expect(errorsOf(validateAnalysis('web', webAnalysis({ tool_settings: { davinci: ['lift +2'] } }))))
    .toContain('tool_settings.davinci: not used for web');

  const lower = webAnalysis({ palette: [{ hex: '#f3eee6', role: 'ground', confidence: 'measured' }] });
  expect(errorsOf(validateAnalysis('web', lower))).toContain('palette[0].hex: must be #RRGGBB uppercase');
});

test('validateAnalysis treats an empty required section as missing and rejects non-objects', () => {
  expect(errorsOf(validateAnalysis('web', webAnalysis({ sections: { ...webAnalysis().sections, layout: [] } }))))
    .toContain('sections.layout: required for web');
  expect(validateAnalysis('web', null).ok).toBe(false);
  expect(validateAnalysis('web', 'nope').ok).toBe(false);
});

test('validateAnalysis explains a malformed family', () => {
  expect(errorsOf(validateAnalysis('web', { ...webAnalysis(), family: { name: 'x' } })).join('\n')).toMatch(/^family: /m);
});

test('applyAnalysis respects locked_fields', () => {
  const fm = { ...minimalRef({ category: 'web' }), tags: ['mine'], family: 'warm-editorial-ui', locked_fields: ['tags', 'family'] };
  const out = applyAnalysis(fm, webAnalysis({ tags: ['ai'] }), 'dither-mono');
  expect(out.tags).toEqual(['mine']);
  expect(out.family).toBe('warm-editorial-ui');
  expect(out.status).toBe('analysed');
  expect(Number.isNaN(Date.parse(out.analysed ?? ''))).toBe(false);
});

test('applyAnalysis writes every unlocked field and keeps locked ones, including section locks', () => {
  const fm = {
    ...minimalRef({ category: 'web', title: 'the user title' }),
    idea: 'user idea',
    palette: [{ hex: '#111111', role: 'mine', confidence: 'measured' as const }],
    sections: { layout: ['user layout'], motion: ['user motion'], stale: ['old'] },
    user_notes: 'keep me',
    locked_fields: ['title', 'palette', 'sections.layout', 'user_notes'],
  };
  const a = webAnalysis({ title: 'AI title', analysis_notes: 'note' });
  const out = applyAnalysis(fm, a, 'dither-mono');
  expect(out.title).toBe('the user title');
  expect(out.palette).toEqual(fm.palette);
  expect(out.idea).toBe(a.idea);
  expect(out.family).toBe('dither-mono');
  expect(out.sections.layout).toEqual(['user layout']);
  expect(out.sections.motion).toEqual(a.sections.motion);
  expect(out.sections.stale).toBeUndefined();
  expect(out.user_notes).toBe('keep me');
  expect(out.analysis_notes).toBe('note');
  expect(out.direction_web_app).toEqual(a.direction_web_app);
});

test('applyAnalysis is pure', () => {
  const fm = { ...minimalRef({ category: 'web' }), status: 'analysed' as const, analysed: '2026-11-01T00:00:00.000Z', locked_fields: ['tags'] };
  const a = webAnalysis();
  const fmBefore = structuredClone(fm);
  const aBefore = structuredClone(a);
  const out = applyAnalysis(fm, a, 'dither-mono');
  expect(out).not.toBe(fm);
  expect(fm).toEqual(fmBefore);
  expect(a).toEqual(aBefore);
  out.palette.push({ hex: '#000000', role: 'x', confidence: 'measured' });
  out.sections.layout!.push('mutated');
  expect(a.palette).toHaveLength(2);
  expect(a.sections.layout).toHaveLength(1);
});

test('applyAnalysis only snapshots a ref that already has an analysis', () => {
  const pending = applyAnalysis(minimalRef({ category: 'web' }), webAnalysis(), 'f');
  expect(pending.previous).toEqual([]);
  const again = applyAnalysis(pending, webAnalysis({ idea: 'second' }), 'f');
  expect(again.previous).toHaveLength(1);
  expect(again.previous[0]).toMatchObject({ idea: webAnalysis().idea, family: 'f', analysed: pending.analysed });
});

test('re-analysis keeps the last 3 previous analyses', () => {
  let fm = minimalRef({ category: 'web' });
  for (let n = 1; n <= 5; n++) fm = applyAnalysis(fm, webAnalysis({ idea: `idea ${n}` }), 'f');
  expect(fm.idea).toBe('idea 5');
  expect(fm.previous.map(p => p.idea)).toEqual(['idea 2', 'idea 3', 'idea 4']);
});

test('saveAnalysis with family.new creates a proposed family', async () => {
  const ref = await createRef({ category: 'web', title: 'Stillpage', source: { kind: 'link', platform: 'website', url: 'https://x.test/' } });
  const r = await saveAnalysis(ref.fm.id, webAnalysis({
    family: { new: true, name: 'Warm Editorial', idea: 'Serif on warm paper', traits: ['serif', 'warm ground', 'one accent'], how_to_apply: ['Use one accent per screen'] },
  }));
  if (!r.ok) throw new Error(r.errors.join('; '));
  expect(r.familyCreated).toBe(true);
  expect(r.family).toMatchObject({ slug: 'warm-editorial', status: 'proposed' });
  expect(r.ref.fm).toMatchObject({ status: 'analysed', family: 'warm-editorial' });
  expect((await readRef(ref.fm.id)).fm.family).toBe('warm-editorial');
  expect((await readFamily('warm-editorial')).status).toBe('proposed');
});

test('saveAnalysis assigns an existing family without creating one', async () => {
  const fam = await proposeFamily({ name: 'Dither Mono', idea: 'i', traits: ['t'], how_to_apply: ['h'] });
  const ref = await createRef({ category: 'web', title: 'Stillpage', source: { kind: 'link', platform: 'website', url: 'https://x.test/' } });
  const r = await saveAnalysis(ref.fm.id, webAnalysis({ family: { slug: fam.slug } }));
  expect(r).toMatchObject({ ok: true, familyCreated: false });
  expect((await readRef(ref.fm.id)).fm.family).toBe('dither-mono');
  expect(await listFamilies()).toHaveLength(1);
});

test('saveAnalysis reports an unknown family slug and writes nothing', async () => {
  const ref = await createRef({ category: 'web', title: 'Stillpage', source: { kind: 'link', platform: 'website', url: 'https://x.test/' } });
  const r = await saveAnalysis(ref.fm.id, webAnalysis({ family: { slug: 'nope' } }));
  expect(r).toEqual({ ok: false, errors: ['family.slug: unknown family "nope"'] });
  expect((await readRef(ref.fm.id)).fm.status).toBe('pending');
});

test('saveAnalysis returns validation errors and leaves the ref untouched', async () => {
  const ref = await createRef({ category: 'photography', title: 'Shot', source: { kind: 'upload', platform: 'upload', file_name: 's.jpg' } });
  const r = await saveAnalysis(ref.fm.id, { ...photoAnalysis(), sections: { light: ['x'] } });
  expect(r.ok).toBe(false);
  expect(r.ok ? [] : r.errors).toContain('sections.composition: required for photography');
  expect((await readRef(ref.fm.id)).fm.status).toBe('pending');
});

test('saveAnalysis ignores the family choice when family is locked and creates nothing', async () => {
  const ref = await createRef({ category: 'web', title: 'Stillpage', source: { kind: 'link', platform: 'website', url: 'https://x.test/' } });
  await editRef(ref.fm.id, { family: 'user-family' }, { lock: true });
  const r = await saveAnalysis(ref.fm.id, webAnalysis({
    family: { new: true, name: 'Ignored', idea: 'i', traits: ['t'], how_to_apply: ['h'] },
  }));
  expect(r).toMatchObject({ ok: true, familyCreated: false });
  expect((await readRef(ref.fm.id)).fm.family).toBe('user-family');
  expect(await listFamilies()).toHaveLength(0);
});

test('saveAnalysis keeps the user edits made after a first analysis and stores the previous analysis', async () => {
  const fam = await proposeFamily({ name: 'Dither Mono', idea: 'i', traits: ['t'], how_to_apply: ['h'] });
  const ref = await createRef({ category: 'web', title: 'Stillpage', source: { kind: 'link', platform: 'website', url: 'https://x.test/' } });
  await saveAnalysis(ref.fm.id, webAnalysis({ family: { slug: fam.slug } }));
  await editRef(ref.fm.id, { tags: ['mine'] }, { lock: true });
  await markForReanalysis(ref.fm.id);
  const r = await saveAnalysis(ref.fm.id, webAnalysis({ tags: ['ai'], idea: 'new idea', family: { slug: fam.slug } }));
  if (!r.ok) throw new Error(r.errors.join('; '));
  expect(r.ref.fm.tags).toEqual(['mine']);
  expect(r.ref.fm.idea).toBe('new idea');
  expect(r.ref.fm.previous).toHaveLength(1);
  expect(r.ref.fm.previous[0]?.idea).toBe(webAnalysis().idea);
});

test('a first-ever analysis creates no snapshot', async () => {
  const fam = await proposeFamily({ name: 'Dither Mono', idea: 'i', traits: ['t'], how_to_apply: ['h'] });
  const ref = await createRef({ category: 'web', title: 'Stillpage', source: { kind: 'link', platform: 'website', url: 'https://x.test/' } });
  const r = await saveAnalysis(ref.fm.id, webAnalysis({ family: { slug: fam.slug } }));
  if (!r.ok) throw new Error(r.errors.join('; '));
  expect(r.ref.fm.previous).toEqual([]);
});

test('markForReanalysis sets pending and keeps everything else', async () => {
  const ref = await createRef({ category: 'web', title: 'Stillpage', user_notes: 'mine', source: { kind: 'link', platform: 'website', url: 'https://x.test/' } });
  const fam = await proposeFamily({ name: 'Dither Mono', idea: 'i', traits: ['t'], how_to_apply: ['h'] });
  await saveAnalysis(ref.fm.id, webAnalysis({ family: { slug: fam.slug } }));
  const before = (await readRef(ref.fm.id)).fm;
  const after = (await markForReanalysis(ref.fm.id)).fm;
  expect(after.status).toBe('pending');
  expect({ ...after, status: before.status }).toEqual(before);
  expect((await readRef(ref.fm.id)).fm.status).toBe('pending');
});

test('updateRefBreakdown applies the patch and locks each patched key', async () => {
  const ref = await createRef({ category: 'web', title: 'Stillpage', source: { kind: 'link', platform: 'website', url: 'https://x.test/' } });
  const fam = await proposeFamily({ name: 'Dither Mono', idea: 'i', traits: ['t'], how_to_apply: ['h'] });
  const out = await updateRefBreakdown(ref.fm.id, {
    palette: [{ hex: '#D16D59', role: 'accent', confidence: 'measured' }],
    sections: { motion: ['Cards rise 12px over 400ms'] },
    family: fam.slug,
    user_notes: 'accent is terracotta',
  });
  expect(out.fm.palette[0]?.hex).toBe('#D16D59');
  expect(out.fm.sections.motion).toEqual(['Cards rise 12px over 400ms']);
  expect(out.fm.family).toBe('dither-mono');
  expect([...out.fm.locked_fields].sort()).toEqual(['family', 'palette', 'sections.motion', 'user_notes']);
  expect((await readRef(ref.fm.id)).fm.locked_fields).toEqual(out.fm.locked_fields);
});

test('updateRefBreakdown patches survive a later saveAnalysis', async () => {
  const ref = await createRef({ category: 'web', title: 'Stillpage', source: { kind: 'link', platform: 'website', url: 'https://x.test/' } });
  const fam = await proposeFamily({ name: 'Dither Mono', idea: 'i', traits: ['t'], how_to_apply: ['h'] });
  await updateRefBreakdown(ref.fm.id, { palette: [{ hex: '#D16D59', role: 'accent', confidence: 'measured' }], sections: { motion: ['mine'] } });
  const r = await saveAnalysis(ref.fm.id, webAnalysis({ family: { slug: fam.slug } }));
  if (!r.ok) throw new Error(r.errors.join('; '));
  expect(r.ref.fm.palette[0]?.hex).toBe('#D16D59');
  expect(r.ref.fm.sections.motion).toEqual(['mine']);
  expect(r.ref.fm.sections.layout).toEqual(webAnalysis().sections.layout);
});

test('updateRefBreakdown validates the patch and throws with the error list', async () => {
  const ref = await createRef({ category: 'web', title: 'Stillpage', source: { kind: 'link', platform: 'website', url: 'https://x.test/' } });
  const bad = (patch: Parameters<typeof updateRefBreakdown>[1]) => updateRefBreakdown(ref.fm.id, patch);
  await expect(bad({ palette: [{ hex: '#d16d59', role: 'a', confidence: 'measured' }] })).rejects.toThrow(AnalysisValidationError);
  await expect(bad({ palette: [{ hex: '#d16d59', role: 'a', confidence: 'measured' }] })).rejects.toThrow(/palette\[0\]\.hex: must be #RRGGBB uppercase/);
  await expect(bad({ tool_settings: { davinci: ['x'] } })).rejects.toThrow(/tool_settings\.davinci: not used for web/);
  await expect(bad({ sections: { layout: [] } })).rejects.toThrow(/sections\.layout: required for web/);
  await expect(bad({ family: 'nope' })).rejects.toThrow(/family: unknown family "nope"/);
  expect((await readRef(ref.fm.id)).fm.locked_fields).toEqual([]);
});

test('loadGuide serves the shared rules plus a template naming every section key', async () => {
  for (const category of CATEGORIES) {
    const guide = await loadGuide(category);
    expect(guide).toMatch('# How to analyse a ref');
    expect(guide).toMatch('Reuse an existing family');
    expect(guide).toMatch(`## Template: ${CATEGORY_LABELS[category]}`);
    for (const spec of SECTION_SPECS[category]) expect(guide).toContain(`\`${spec.key}\``);
    for (const tool of TOOL_SETTINGS_FOR[category]) expect(guide).toContain(`tool_settings.${tool}`);
  }
});

test('the photography guide lists only real Lightroom key names', async () => {
  const guide = await loadGuide('photography');
  for (const key of LIGHTROOM_KEYS.filter(k => !/^(Hue|Saturation|Luminance)Adjustment/.test(k))) expect(guide).toContain(key);
  expect(guide).toMatch('style.json');
});

test('applyAnalysis snapshots a ref sent back to pending, because it still has an analysis', () => {
  const analysed = applyAnalysis(minimalRef({ category: 'web' }), webAnalysis(), 'f');
  const out = applyAnalysis({ ...analysed, status: 'pending' }, webAnalysis({ idea: 'second' }), 'f');
  expect(out.previous).toHaveLength(1);
});

test('updateRefBreakdown reports a null section value as a validation error, not a TypeError', async () => {
  const ref = await createRef({ category: 'web', title: 'Stillpage', source: { kind: 'link', platform: 'website', url: 'https://x.test/' } });
  const bad = { sections: { layout: null } } as unknown as Parameters<typeof updateRefBreakdown>[1];
  await expect(updateRefBreakdown(ref.fm.id, bad)).rejects.toThrow(AnalysisValidationError);
  const badTools = { tool_settings: null } as unknown as Parameters<typeof updateRefBreakdown>[1];
  await expect(updateRefBreakdown(ref.fm.id, badTools)).rejects.toThrow(AnalysisValidationError);
});
