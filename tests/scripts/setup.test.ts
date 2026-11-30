import { afterEach, expect, test, vi } from 'vitest';
import { REPO_ROOT } from '../../src/core/config.ts';
import { MCP_NAME, checkTools, mcpAddArgs, mcpRemoveArgs, removeMcp, toolFix } from '../../scripts/setup.ts';
import type { Exec } from '../../scripts/setup.ts';

afterEach(() => {
  vi.unstubAllEnvs();
});

const enoent = () => Object.assign(new Error('spawn yt-dlp ENOENT'), { code: 'ENOENT' });

test('mcpAddArgs registers the stdio server at user scope', () => {
  expect(mcpAddArgs('/Users/you/Design Curation', {})).toEqual([
    'mcp', 'add', '--scope', 'user', 'design-curation', '--',
    'node', '--disable-warning=ExperimentalWarning', '/Users/you/Design Curation/src/mcp/main.ts',
  ]);
});

test('mcpAddArgs passes a moved library and profile on, and can name the node to run', () => {
  const args = mcpAddArgs('/repo', { DC_LIBRARY_DIR: '/Volumes/Archive/library', DC_PROFILE_DIR: '/p', HOME: '/Users/you' }, '/opt/homebrew/bin/node');
  expect(args).toEqual([
    'mcp', 'add', '--scope', 'user', 'design-curation',
    '-e', 'DC_LIBRARY_DIR=/Volumes/Archive/library', '-e', 'DC_PROFILE_DIR=/p', '--',
    '/opt/homebrew/bin/node', '--disable-warning=ExperimentalWarning', '/repo/src/mcp/main.ts',
  ]);
  expect(mcpAddArgs().at(-1)).toBe(`${REPO_ROOT}/src/mcp/main.ts`);
});

test('tool fixes use Homebrew on macOS and winget on Windows', () => {
  expect(toolFix('ffmpeg', 'darwin')).toBe('brew install ffmpeg');
  expect(toolFix('yt-dlp', 'darwin')).toBe('brew install yt-dlp');
  expect(toolFix('ffmpeg', 'win32')).toBe('winget install --id Gyan.FFmpeg -e');
  expect(toolFix('yt-dlp', 'win32')).toBe('winget install --id yt-dlp.yt-dlp -e');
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

  const tools = await checkTools(exec, 'darwin');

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

  const missing = (await checkTools(exec, 'darwin')).filter(tool => !tool.ok);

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
