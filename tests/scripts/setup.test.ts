import { afterEach, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import * as setup from '../../scripts/setup.ts';
import { MCP_NAME, checkTools, mcpRemoveArgs, removeMcp } from '../../scripts/setup.ts';
import type { Exec } from '../../scripts/setup.ts';

afterEach(() => {
  vi.unstubAllEnvs();
});

const enoent = () => Object.assign(new Error('spawn yt-dlp ENOENT'), { code: 'ENOENT' });

test('setup no longer registers an MCP server (the server is remote now)', () => {
  expect('mcpAddArgs' in setup).toBe(false);
  const source = fs.readFileSync(new URL('../../scripts/setup.ts', import.meta.url), 'utf8');
  expect(source).not.toMatch(/'mcp',\s*'add'/);
  expect(source).not.toContain('claude mcp add');
});

test('the MCP name and remove args stay for uninstall-mcp', () => {
  expect(MCP_NAME).toBe('design-curation');
  expect(mcpRemoveArgs()).toEqual(['mcp', 'remove', '--scope', 'user', 'design-curation']);
});

test('checkTools reports a missing yt-dlp with its fix', async () => {
  const exec = vi.fn<Exec>(async cmd => {
    if (cmd === 'yt-dlp') throw enoent();
    return { stdout: `${cmd} 1.0\n`, stderr: '' };
  });

  const tools = await checkTools(exec);

  expect(tools).toEqual([
    { name: 'ffmpeg', ok: true },
    { name: 'ffprobe', ok: true },
    { name: 'yt-dlp', ok: false, fix: 'brew install yt-dlp' },
  ]);
  expect(exec.mock.calls.map(([cmd, args]) => [cmd, ...args])).toEqual([
    ['ffmpeg', '-version'],
    ['ffprobe', '-version'],
    ['yt-dlp', '--version'],
  ]);
});

test('checkTools offers brew install ffmpeg for a missing ffmpeg or ffprobe', async () => {
  const exec = vi.fn<Exec>(async cmd => {
    if (cmd === 'ffmpeg' || cmd === 'ffprobe') throw enoent();
    return { stdout: '', stderr: '' };
  });

  const missing = (await checkTools(exec)).filter(tool => !tool.ok);

  expect(missing).toEqual([
    { name: 'ffmpeg', ok: false, fix: 'brew install ffmpeg' },
    { name: 'ffprobe', ok: false, fix: 'brew install ffmpeg' },
  ]);
});

test('checkTools checks the yt-dlp the capture uses (DC_YTDLP)', async () => {
  vi.stubEnv('DC_YTDLP', '/opt/tools/yt-dlp');
  const exec = vi.fn<Exec>(async () => ({ stdout: '', stderr: '' }));

  await checkTools(exec);

  expect(exec).toHaveBeenCalledWith('/opt/tools/yt-dlp', ['--version']);
});

test('removeMcp ignores "not found" but not other failures', async () => {
  const notFound = Object.assign(new Error('Command failed'), {
    stderr: 'No MCP server named "design-curation" in user scope',
  });
  await expect(removeMcp(vi.fn<Exec>(async () => { throw notFound; }))).resolves.toBe(false);

  const exec = vi.fn<Exec>(async () => ({ stdout: 'Removed MCP server design-curation', stderr: '' }));
  await expect(removeMcp(exec)).resolves.toBe(true);
  expect(exec).toHaveBeenCalledWith('claude', ['mcp', 'remove', '--scope', 'user', 'design-curation']);

  const broken = Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' });
  await expect(removeMcp(vi.fn<Exec>(async () => { throw broken; }))).rejects.toThrow('ENOENT');
});
