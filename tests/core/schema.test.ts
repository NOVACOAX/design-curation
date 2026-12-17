import { afterEach, expect, test } from 'vitest';
import { PaletteEntry, RefFrontMatter } from '../../src/core/schema.ts';
import { CATEGORIES, SECTION_SPECS, TOOL_SETTINGS_FOR } from '../../src/core/categories.ts';
import { paths } from '../../src/core/config.ts';
import { minimalRef } from '../helpers.ts';

const originalLibraryDir = process.env.DC_LIBRARY_DIR;
afterEach(() => {
  if (originalLibraryDir === undefined) delete process.env.DC_LIBRARY_DIR;
  else process.env.DC_LIBRARY_DIR = originalLibraryDir;
});

test('accepts a minimal pending ref', () => {
  expect(RefFrontMatter.parse(minimalRef({ category: 'web' })).status).toBe('pending');
});
test('rejects lowercase or short hex', () => {
  expect(() => PaletteEntry.parse({ hex: '#f3eee6', role: 'ground', confidence: 'measured' })).toThrow();
  expect(() => PaletteEntry.parse({ hex: '#FFF', role: 'ground', confidence: 'measured' })).toThrow();
});
test('every category has section specs and motion follows the style-guide outline', () => {
  for (const c of CATEGORIES) expect(SECTION_SPECS[c].length).toBeGreaterThan(0);
  expect(SECTION_SPECS.motion.map(s => s.key)).toEqual(['look','type','rhythm','transitions','movement','holds','accent_rules','never_do','output','sound']);
});
test('paths() follows DC_LIBRARY_DIR at call time', () => {
  process.env.DC_LIBRARY_DIR = '/tmp/x-lib';
  expect(paths().refs).toBe('/tmp/x-lib/refs');
});
test('only states, texture and sound sections are optional', () => {
  const optional = new Set(CATEGORIES.flatMap(c => SECTION_SPECS[c].filter(s => !s.required).map(s => s.key)));
  expect([...optional].sort()).toEqual(['sound', 'states', 'texture']);
});
test('tool settings per category', () => {
  expect(TOOL_SETTINGS_FOR.photography).toEqual(['lightroom', 'photoshop']);
});
