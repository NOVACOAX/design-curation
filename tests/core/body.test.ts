import { expect, test } from 'vitest';
import { renderBody } from '../../src/core/body.ts';
import { minimalRef } from '../helpers.ts';

const full = () =>
  minimalRef({
    category: 'photography',
    idea: 'Cool shadows, warm skin',
    family: 'print-tech-paper',
    tags: ['grain', 'portrait'],
    palette: [
      { hex: '#112233', role: 'shadow', confidence: 'measured' },
      { hex: '#AABBCC', role: 'sky', confidence: 'estimated' },
    ],
    fonts: [
      { name: 'Instrument Serif', role: 'title', confidence: 'confirmed' },
      { name: 'Helvetica Now', role: 'body', size_hint: '14px', confidence: 'estimated' },
    ],
    sections: { light: ['Soft window light'], composition: ['Centred, 50mm'] },
    direction_web_app: { carry_over: ['Quiet palette'], adapt: ['Grain as texture'], avoid: ['Pure black'] },
    tool_settings: { lightroom: { Highlights2012: -40, Shadows2012: 25 }, photoshop: ['Dodge and burn the cheek'] },
    analysis_notes: 'Estimated from a JPEG.',
    user_notes: 'Use for the cover',
    source: { kind: 'link', platform: 'instagram', url: 'https://instagram.com/p/x', author: 'someone' },
  });

test('renderBody includes the title, idea blockquote, family and tags', () => {
  const body = renderBody(full());
  expect(body).toContain('# Stillpage');
  expect(body).toContain('> Cool shadows, warm skin');
  expect(body).toContain('print-tech-paper');
  expect(body).toContain('grain, portrait');
});

test('renderBody includes the Direction for web/app heading and its three lists', () => {
  const body = renderBody(full());
  expect(body).toContain('Direction for web/app');
  expect(body).toMatch(/Carry over[\s\S]*- Quiet palette/);
  expect(body).toMatch(/Adapt[\s\S]*- Grain as texture/);
  expect(body).toMatch(/Avoid[\s\S]*- Pure black/);
});

test('renderBody marks estimated palette and font values with (est.)', () => {
  const body = renderBody(full());
  expect(body).toContain('Helvetica Now (est.)');
  expect(body).toContain('#AABBCC (est.)');
  expect(body).not.toContain('#112233 (est.)');
  expect(body).not.toContain('Instrument Serif (est.)');
});

test('renderBody writes the Lightroom settings as a table', () => {
  const body = renderBody(full());
  expect(body).toContain('Highlights2012 | -40');
  expect(body).toContain('Shadows2012 | 25');
  expect(body).toContain('Dodge and burn the cheek');
});

test('renderBody labels sections from SECTION_SPECS and skips empty ones', () => {
  const body = renderBody(full());
  expect(body).toContain('## Light');
  expect(body).toContain('- Soft window light');
  expect(body).toContain('## Composition');
  expect(body).not.toContain('## Colour grade');
});

test('renderBody lists the page an upload was found on', () => {
  const body = renderBody(
    minimalRef({ source: { kind: 'upload', platform: 'upload', file_name: 'a.png', page_url: 'https://site.test/work' } }),
  );
  expect(body).toContain('- Found on: https://site.test/work');
  expect(body.indexOf('## Source')).toBeLessThan(body.indexOf('Found on:'));
});

test('renderBody includes notes and source, and copes with a bare ref', () => {
  const body = renderBody(full());
  expect(body).toContain('Use for the cover');
  expect(body).toContain('Estimated from a JPEG.');
  expect(body).toContain('https://instagram.com/p/x');
  const bare = renderBody(minimalRef());
  expect(bare).toContain('# Stillpage');
  expect(bare).not.toContain('Direction for web/app');
});

test('renderBody ends with a Recipe section when the ref has one, and not otherwise', () => {
  const recipe = { made_with: ['remotion'], credit: 'Video Shotcraft', licence: 'Apache-2.0', upstream: 'https://example.com/x', updated: '2026-12-11T00:00:00.000Z' };
  const body = renderBody(minimalRef({ recipe }));
  const section = body.slice(body.indexOf('## Recipe'));
  expect(body.indexOf('## Recipe')).toBeGreaterThan(body.indexOf('## Source'));
  expect(section).toContain('Video Shotcraft');
  expect(section).toContain('Apache-2.0');
  expect(section).toContain('recipe/guide.md');
  expect(renderBody(minimalRef())).not.toContain('## Recipe');
});
