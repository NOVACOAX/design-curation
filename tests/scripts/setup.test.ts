import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { REPO_ROOT } from '../../src/core/config.ts';
import {
  MCP_NAME, binScript, checkTools, claudeConfigFile, isMissingCommand, mcpAddArgs, mcpConfigEntry, mcpInConfig, mcpRemoveArgs,
  registerLocalMcp, removeMcp, setMcpInConfig, toolFix, unregisterLocalMcp,
} from '../../scripts/setup.ts';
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

const tempFile = async (name: string) => path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'dc-setup-')), name);

test('claudeConfigFile is ~/.claude.json, or inside CLAUDE_CONFIG_DIR', () => {
  expect(claudeConfigFile({}, '/Users/you')).toBe('/Users/you/.claude.json');
  expect(claudeConfigFile({ CLAUDE_CONFIG_DIR: '/cfg' }, '/Users/you')).toBe('/cfg/.claude.json');
});

test('mcpConfigEntry matches what `claude mcp add` would register', () => {
  expect(mcpConfigEntry('/repo', { DC_LIBRARY_DIR: '/lib', HOME: '/h' }, '/usr/local/bin/node')).toEqual({
    type: 'stdio',
    command: '/usr/local/bin/node',
    args: ['--disable-warning=ExperimentalWarning', '/repo/src/mcp/main.ts'],
    env: { DC_LIBRARY_DIR: '/lib' },
  });
});

test('setMcpInConfig adds and removes the server and keeps everything else in the file', async () => {
  const file = await tempFile('.claude.json');
  await fs.writeFile(file, JSON.stringify({ numStartups: 7, mcpServers: { other: { type: 'http', url: 'x' } } }));

  expect(await setMcpInConfig(mcpConfigEntry('/repo', {}, 'node'), file)).toBe(true);
  const written = JSON.parse(await fs.readFile(file, 'utf8'));
  expect(written.numStartups).toBe(7);
  expect(Object.keys(written.mcpServers)).toEqual(['other', MCP_NAME]);
  expect(await mcpInConfig(file)).toBe(true);

  expect(await setMcpInConfig(null, file)).toBe(true);
  expect(await setMcpInConfig(null, file)).toBe(false);
  expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ numStartups: 7, mcpServers: { other: { type: 'http', url: 'x' } } });
  expect(await fs.readdir(path.dirname(file))).toEqual(['.claude.json']);
});

test('setMcpInConfig creates a missing file but never touches one that isn\'t JSON', async () => {
  const fresh = await tempFile('.claude.json');
  await setMcpInConfig(mcpConfigEntry('/repo', {}, 'node'), fresh);
  expect(Object.keys(JSON.parse(await fs.readFile(fresh, 'utf8')).mcpServers)).toEqual([MCP_NAME]);

  const broken = await tempFile('.claude.json');
  await fs.writeFile(broken, '{ not json');
  await expect(setMcpInConfig(mcpConfigEntry('/repo', {}, 'node'), broken)).rejects.toThrow();
  expect(await fs.readFile(broken, 'utf8')).toBe('{ not json');
  expect(await mcpInConfig(broken)).toBe(false);
});

test('isMissingCommand knows ENOENT and cmd.exe\'s "not recognized"', () => {
  expect(isMissingCommand(enoent())).toBe(true);
  expect(isMissingCommand(Object.assign(new Error('Command failed: claude mcp get'), {
    stderr: "'claude' is not recognized as an internal or external command,\r\noperable program or batch file.",
  }))).toBe(true);
  expect(isMissingCommand(Object.assign(new Error('Command failed'), { stderr: 'No MCP server found with name: x' }))).toBe(false);
});

test('without a claude command, the local MCP goes into Claude Code\'s settings file', async () => {
  const file = await tempFile('.claude.json');
  const missing = vi.fn<Exec>(async () => {
    throw Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' });
  });

  expect(await registerLocalMcp(missing, '/usr/bin/node', file)).toBe('config-file');
  expect(JSON.parse(await fs.readFile(file, 'utf8')).mcpServers[MCP_NAME].command).toBe('/usr/bin/node');
  expect(await unregisterLocalMcp(missing, file)).toBe(true);
  expect(await mcpInConfig(file)).toBe(false);
});

test('with a claude command, registering uses it and leaves the settings file alone', async () => {
  const file = await tempFile('.claude.json');
  const exec = vi.fn<Exec>(async () => ({ stdout: '', stderr: '' }));
  expect(await registerLocalMcp(exec, '/usr/bin/node', file)).toBe('claude');
  expect(exec.mock.calls.map(([cmd, args]) => [cmd, args[0], args[1]])).toEqual([['claude', 'mcp', 'remove'], ['claude', 'mcp', 'add']]);
  await expect(fs.access(file)).rejects.toThrow();
});

test('setup runs Playwright and Vite with Node directly, not through pnpm', () => {
  expect(binScript('vite', '/repo')).toBe('/repo/node_modules/vite/bin/vite.js');
  expect(binScript('playwright', '/repo')).toBe('/repo/node_modules/playwright/cli.js');
});
