import type { RefFrontMatter } from '../src/core/schema.ts';

/** A fully valid pending ref front matter; override any field per test. */
export function minimalRef(overrides: Partial<RefFrontMatter> = {}): RefFrontMatter {
  return {
    id: 1,
    slug: 'stillpage',
    title: 'Stillpage',
    category: 'web',
    status: 'pending',
    added: '2026-11-13T09:00:00.000Z',
    source: { kind: 'link', platform: 'website', url: 'https://example.com/' },
    capture: { state: 'queued', updated: '2026-11-13T09:00:00.000Z' },
    tags: [],
    palette: [],
    fonts: [],
    sections: {},
    locked_fields: [],
    previous: [],
    ...overrides,
  };
}
