import { afterEach, beforeEach, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { paths } from '../../src/core/config.ts';
import { makeLinker } from '../../src/mcp/links.ts';

let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-links-'));
  process.env.DC_LIBRARY_DIR = tmp;
});
afterEach(async () => {
  delete process.env.DC_LIBRARY_DIR;
  await fs.rm(tmp, { recursive: true, force: true });
});

test('links a file under refs, unsigned without a key', () => {
  const link = makeLinker('http://h:1/', null);
  expect(link(path.join(paths().refs, '0001-a', 'ref.md'))).toBe('http://h:1/media/0001-a/ref.md');
});

test('throws for files outside refs', () => {
  const link = makeLinker('http://h:1', 'k', () => 0);
  expect(() => link(path.join(tmp, 'index.sqlite'))).toThrow();
  expect(() => link(path.join(paths().refs, '..', 'x.png'))).toThrow();
  expect(() => link('/etc/passwd')).toThrow();
  expect(() => link(paths().refs)).toThrow();
});
