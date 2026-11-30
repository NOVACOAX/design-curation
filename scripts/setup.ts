// Setup: checks the system tools, installs the capture browser, creates the library and builds the app.
// `pnpm run install-local` runs the same steps, then installs the app on this computer and registers the
// MCP server with Claude Code. On a home server the MCP is reached over HTTP instead (`pnpm run register-mcp`).
// Run: pnpm install && pnpm run setup
//
// It never starts the server and never touches existing refs.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { PORT, REPO_ROOT, paths } from '../src/core/config.ts';
import { needsShell, shellArgs } from './platform.ts';

export const MCP_NAME = 'design-curation';

/** Runs a command to completion and returns its output; rejects on a non-zero exit or a missing binary. */
export type Exec = (cmd: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;

const execFileAsync = promisify(execFile);
export const defaultExec: Exec = (cmd, args) => execFileAsync(cmd, shellArgs(cmd, args), { encoding: 'utf8', shell: needsShell(cmd) });

export type ToolCheck = { name: string; ok: boolean; fix?: string };

/** How to install a missing tool here: Homebrew on macOS, winget on Windows. */
export function toolFix(tool: 'ffmpeg' | 'yt-dlp', platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return tool === 'ffmpeg' ? 'winget install --id Gyan.FFmpeg -e' : 'winget install --id yt-dlp.yt-dlp -e';
  if (platform === 'linux') return tool === 'ffmpeg' ? 'sudo apt install ffmpeg' : 'pipx install yt-dlp';
  return `brew install ${tool}`;
}

/** The binaries capture needs. yt-dlp honours DC_YTDLP, as `src/capture/video.ts` does. */
const TOOLS = (platform: NodeJS.Platform): { name: string; cmd: string; args: string[]; fix: string }[] => [
  { name: 'ffmpeg', cmd: 'ffmpeg', args: ['-version'], fix: toolFix('ffmpeg', platform) },
  { name: 'ffprobe', cmd: 'ffprobe', args: ['-version'], fix: toolFix('ffmpeg', platform) },
  { name: 'yt-dlp', cmd: process.env.DC_YTDLP || 'yt-dlp', args: ['--version'], fix: toolFix('yt-dlp', platform) },
];

export async function checkTools(exec: Exec = defaultExec, platform: NodeJS.Platform = process.platform): Promise<ToolCheck[]> {
  const results: ToolCheck[] = [];
  for (const tool of TOOLS(platform)) {
    try {
      await exec(tool.cmd, tool.args);
      results.push({ name: tool.name, ok: true });
    } catch {
      results.push({ name: tool.name, ok: false, fix: tool.fix });
    }
  }
  return results;
}

/** Settings the MCP server must share with the app server, or the two would see different libraries. */
const PASSED_ENV = ['DC_LIBRARY_DIR', 'DC_PROFILE_DIR', 'DC_YTDLP'] as const;

/** `claude mcp add` arguments for the stdio MCP server, which reads the library directly (no server needed). */
export function mcpAddArgs(repoRoot: string = REPO_ROOT, env: NodeJS.ProcessEnv = process.env, node = 'node'): string[] {
  const passed = PASSED_ENV.filter(key => env[key]).flatMap(key => ['-e', `${key}=${env[key]}`]);
  return [
    'mcp', 'add', '--scope', 'user', MCP_NAME, ...passed, '--',
    node, '--disable-warning=ExperimentalWarning', path.join(repoRoot, 'src', 'mcp', 'main.ts'),
  ];
}

/** Whether a command failed because it isn't installed (ENOENT, or cmd.exe's "is not recognized"). */
export const isMissingCommand = (error: unknown): boolean => {
  const { code, stderr = '', message = '' } = error as { code?: unknown; stderr?: string; message?: string };
  return code === 'ENOENT' || /not (found|recognized as an internal)/i.test(`${stderr}\n${message}`);
};

/**
 * Claude Code's own settings file, which holds the user-scope MCP servers. The Claude desktop app runs
 * Claude Code without putting a `claude` command on the PATH, so the installer writes here then.
 */
export function claudeConfigFile(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  return path.join(env.CLAUDE_CONFIG_DIR || home, '.claude.json');
}

/** The entry `claude mcp add` writes for the stdio MCP server (see `mcpAddArgs`). */
export function mcpConfigEntry(repoRoot: string = REPO_ROOT, env: NodeJS.ProcessEnv = process.env, node = 'node') {
  return {
    type: 'stdio',
    command: node,
    args: ['--disable-warning=ExperimentalWarning', path.join(repoRoot, 'src', 'mcp', 'main.ts')],
    env: Object.fromEntries(PASSED_ENV.filter(key => env[key]).map(key => [key, env[key]!])),
  };
}

async function readClaudeConfig(file: string): Promise<Record<string, unknown> | null> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch {
    return null;
  }
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${file} isn't a JSON object; left it alone.`);
  return value as Record<string, unknown>;
}

const serversIn = (config: Record<string, unknown> | null): Record<string, unknown> => {
  const servers = config?.mcpServers;
  return servers && typeof servers === 'object' && !Array.isArray(servers) ? servers as Record<string, unknown> : {};
};

/** Whether Claude Code's settings file lists the MCP server at user scope. */
export async function mcpInConfig(file: string = claudeConfigFile()): Promise<boolean> {
  return MCP_NAME in serversIn(await readClaudeConfig(file).catch(() => null));
}

/**
 * Sets (or, with null, removes) the MCP server in Claude Code's settings file, keeping everything else
 * in it. Written beside the file and renamed over it, so a failure never leaves half a file.
 * Resolves whether the file changed. A file that isn't JSON is never touched.
 */
export async function setMcpInConfig(entry: ReturnType<typeof mcpConfigEntry> | null, file: string = claudeConfigFile()): Promise<boolean> {
  const config = await readClaudeConfig(file);
  const servers = serversIn(config);
  if (entry === null && !(MCP_NAME in servers)) return false;
  const next = { ...(config ?? {}), mcpServers: { ...servers } as Record<string, unknown> };
  if (entry === null) delete next.mcpServers[MCP_NAME];
  else next.mcpServers[MCP_NAME] = entry;
  const temp = `${file}.design-curation-${process.pid}.tmp`;
  await fs.writeFile(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(temp, file);
  return true;
}

/**
 * Registers the local stdio MCP server at user scope, replacing an earlier registration. Uses the
 * `claude` command when there is one, or else writes Claude Code's settings file. Resolves which.
 */
export async function registerLocalMcp(exec: Exec = defaultExec, node: string = process.execPath, file: string = claudeConfigFile()): Promise<'claude' | 'config-file'> {
  try {
    await removeMcp(exec);
    await exec('claude', mcpAddArgs(REPO_ROOT, process.env, node));
    return 'claude';
  } catch (error) {
    if (!isMissingCommand(error)) throw error;
  }
  await setMcpInConfig(mcpConfigEntry(REPO_ROOT, process.env, node), file);
  return 'config-file';
}

/** Removes the local registration, with the `claude` command or else from the settings file. Resolves whether there was one. */
export async function unregisterLocalMcp(exec: Exec = defaultExec, file: string = claudeConfigFile()): Promise<boolean> {
  try {
    return await removeMcp(exec);
  } catch (error) {
    if (!isMissingCommand(error)) throw error;
  }
  return setMcpInConfig(null, file);
}

export function mcpRemoveArgs(): string[] {
  return ['mcp', 'remove', '--scope', 'user', MCP_NAME];
}

const isNotFound = (error: unknown): boolean => {
  const { stderr = '', stdout = '', message = '' } = error as { stderr?: string; stdout?: string; message?: string };
  return /no (user-scoped )?mcp server/i.test(`${stderr}\n${stdout}\n${message}`);
};

/** Removes the user-scope registration. Resolves false when there was none; other failures reject. */
export async function removeMcp(exec: Exec = defaultExec): Promise<boolean> {
  try {
    await exec('claude', mcpRemoveArgs());
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

/** Runs a long step with its output shown live: one or more commands, one after another. */
async function step(label: string, ...commands: [string, string[]][]): Promise<void> {
  console.log(`\n→ ${label}`);
  for (const [cmd, args] of commands) {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(cmd, shellArgs(cmd, args), { cwd: REPO_ROOT, stdio: 'inherit', shell: needsShell(cmd) });
      child.on('error', reject);
      child.on('exit', code => (code === 0 ? resolve() : reject(new Error(`${label} failed (${path.basename(cmd)} exited ${code})`))));
    });
  }
}

/**
 * A dependency's command-line script, run with this Node. Setup then needs no package manager, which
 * matters on Windows, where pnpm can fail to switch versions inside the Claude desktop app's package.
 */
export const binScript = (pkg: 'playwright' | 'vite', repo: string = REPO_ROOT): string =>
  path.join(repo, 'node_modules', pkg, pkg === 'vite' ? path.join('bin', 'vite.js') : 'cli.js');

/** Where `buildExtension` puts the unpacked Chrome extension. */
export const EXTENSION_DIR = path.join(REPO_ROOT, 'extension', 'dist');

/** Builds the Chrome extension to extension/dist, as `pnpm run build:extension` does. */
export async function buildExtension(): Promise<void> {
  const vite = binScript('vite');
  await step('Building the Chrome extension',
    [process.execPath, [vite, 'build', '-c', 'extension/vite.config.ts', '--logLevel', 'warn']],
    [process.execPath, [vite, 'build', '-c', 'extension/vite.content.config.ts', '--logLevel', 'warn']]);
}

/** The shared setup steps. Rejects with the missing tools when capture can't work yet. */
export async function runSetup(again = 'pnpm run setup'): Promise<void> {
  console.log('→ Checking system tools');
  const tools = await checkTools();
  for (const tool of tools) console.log(`  ${tool.ok ? '✓' : '✗'} ${tool.name}${tool.ok ? '' : ` — ${tool.fix}`}`);
  if (tools.some(tool => !tool.ok)) {
    throw new Error(`Install the missing tools above, then run \`${again}\` again.`);
  }

  await step('Installing the capture browser (Playwright Chromium)', [process.execPath, [binScript('playwright'), 'install', 'chromium']]);

  const { library, refs, families, trash } = paths();
  for (const dir of [refs, families, trash]) await fs.mkdir(dir, { recursive: true });
  const shown = path.relative(REPO_ROOT, library);
  console.log(`\n→ Library ready at ${shown && !shown.startsWith('..') && !path.isAbsolute(shown) ? shown : library}`);

  await step('Building the app', [process.execPath, [binScript('vite'), 'build', 'web', '--logLevel', 'warn']]);
  await step('Drawing the app icons', [process.execPath, ['scripts/make-icons.ts']]);
}

async function main(): Promise<void> {
  try {
    await runSetup();
  } catch (error) {
    console.error(`\n${(error as Error).message}`);
    process.exit(1);
  }
  console.log(`
Done.
  Run: pnpm run server
  Open http://127.0.0.1:${PORT}`);
}

if (import.meta.main) await main();
