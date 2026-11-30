// What differs between macOS and Windows for a local install: where files go, which browser opens the app,
// and how a link scheme (design-curation-start://, design-curation-signin://) is handed to a script.
// macOS gets an AppleScript applet (links arrive as an Apple Event, which a shell script can't read);
// Windows gets a per-user registry entry that runs a hidden VBScript, so no console window flashes.
//
// Windows support is new and hasn't been tested on a real Windows machine yet.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PORT } from '../src/core/config.ts';
import type { Exec } from './setup.ts';
import { shQuote } from './shell.ts';

export const APP_NAME = 'Design Curation';
export const APP_URL = `http://127.0.0.1:${PORT}/`;
export const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

export type AppDirs = {
  /** Per-user app data: the starter, the sign-in helper's config and profile. */
  support: string;
  logs: string;
};

export function appDirs(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): AppDirs {
  if (platform === 'darwin') {
    return {
      support: path.join(home, 'Library', 'Application Support', APP_NAME),
      logs: path.join(home, 'Library', 'Logs', APP_NAME),
    };
  }
  if (platform === 'win32') {
    const roaming = env.APPDATA || path.win32.join(home, 'AppData', 'Roaming');
    const local = env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local');
    return { support: path.win32.join(roaming, APP_NAME), logs: path.win32.join(local, APP_NAME, 'Logs') };
  }
  return { support: path.join(home, '.config', 'design-curation'), logs: path.join(home, '.local', 'state', 'design-curation') };
}

/** Commands that Windows may install as `.cmd` shims, which only start through a shell. */
const CMD_SHIMS = new Set(['pnpm', 'npm', 'npx', 'claude']);

/**
 * Whether `cmd` must start through a shell here. Only the shims do: real programs such as `reg` get their
 * arguments exactly as given, which matters for values holding quotes or %1.
 */
export const needsShell = (cmd: string, platform: NodeJS.Platform = process.platform): boolean => platform === 'win32' && CMD_SHIMS.has(cmd);

/** Quotes one argument for cmd.exe when it has spaces or characters cmd would act on. */
export const cmdQuote = (arg: string): string => (/[\s"&|<>^()%!]/.test(arg) || arg === '' ? `"${arg.replaceAll('"', '""')}"` : arg);

/** Arguments for `cmd`, quoted for cmd.exe when it starts through a shell. */
export const shellArgs = (cmd: string, args: string[], platform: NodeJS.Platform = process.platform): string[] =>
  (needsShell(cmd, platform) ? args.map(cmdQuote) : args);

/** Settings a started-from-a-link process must keep: links arrive with a bare PATH, and capture needs ffmpeg and yt-dlp. */
export const BAKED_ENV = ['PATH', 'DC_LIBRARY_DIR', 'DC_PROFILE_DIR', 'DC_YTDLP'] as const;

/** Drops the entries `pnpm run` adds for the duration of a script, and repeats. */
export function cleanPath(value: string, separator: string = path.delimiter): string {
  const keep = value.split(separator).filter(dir => dir && !/node_modules[\\/]\.bin$/.test(dir) && !dir.includes('node-gyp-bin'));
  return [...new Set(keep)].join(separator);
}

/** The baked settings that are set, with PATH cleaned. */
export function bakedEnv(env: NodeJS.ProcessEnv, separator: string = path.delimiter): [string, string][] {
  return BAKED_ENV.filter(key => env[key]).map(key => [key, key === 'PATH' ? cleanPath(env[key]!, separator) : env[key]!]);
}

// ---------------------------------------------------------------------------
// Browsers
// ---------------------------------------------------------------------------

/** A browser that can install the app as a PWA (Chromium-based), in order of preference. */
export type Browser = { name: string; path: string };

export function browserCandidates(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): Browser[] {
  if (platform === 'darwin') {
    const apps = ['/Applications', path.join(home, 'Applications')];
    const names = ['Google Chrome', 'Microsoft Edge', 'Brave Browser'];
    return names.flatMap(name => apps.map(dir => ({ name, path: path.join(dir, `${name}.app`) })));
  }
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter((dir): dir is string => Boolean(dir));
    const exes: [string, string][] = [
      ['Google Chrome', path.win32.join('Google', 'Chrome', 'Application', 'chrome.exe')],
      ['Microsoft Edge', path.win32.join('Microsoft', 'Edge', 'Application', 'msedge.exe')],
      ['Brave', path.win32.join('BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')],
    ];
    return exes.flatMap(([name, rel]) => roots.map(root => ({ name, path: path.win32.join(root, rel) })));
  }
  return [];
}

const exists = (file: string): Promise<boolean> => fs.access(file).then(() => true, () => false);

export async function findBrowser(platform: NodeJS.Platform = process.platform): Promise<Browser | null> {
  for (const candidate of browserCandidates(platform)) if (await exists(candidate.path)) return candidate;
  return null;
}

/** The command that opens `url` in `browser` (or the default browser when there is none). */
export function openUrlCommand(url: string, browser: Browser | null, platform: NodeJS.Platform = process.platform): [string, string[]] {
  if (platform === 'darwin') return browser ? ['open', ['-a', browser.path, url]] : ['open', [url]];
  if (platform === 'win32') return browser ? [browser.path, [url]] : ['cmd', ['/c', 'start', '""', url]];
  return ['xdg-open', [url]];
}

// ---------------------------------------------------------------------------
// Link schemes on macOS: an AppleScript applet
// ---------------------------------------------------------------------------

export const appleString = (text: string): string => `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;

/** A /bin/sh command line that sets the baked env, then runs `node script ...args` in the background, appending to `log`. */
export function backgroundCommand({ node, script, args = [], env, log }: {
  node: string; script: string; args?: string[]; env: NodeJS.ProcessEnv; log: string;
}): string {
  const exports = bakedEnv(env, ':').map(([key, value]) => `export ${key}=${shQuote(value)}; `).join('');
  const argv = [node, '--disable-warning=ExperimentalWarning', script, ...args].map(shQuote).join(' ');
  return `${exports}${argv} >> ${shQuote(log)} 2>&1 &`;
}

export type AppletSpec = {
  /** Where the .app goes. */
  app: string;
  id: string;
  name: string;
  scheme: string;
  /** The AppleScript source. */
  source: string;
};

export async function bundleId(app: string): Promise<string | null> {
  try {
    const xml = await fs.readFile(path.join(app, 'Contents', 'Info.plist'), 'utf8');
    return /<key>CFBundleIdentifier<\/key>\s*<string>([^<]*)<\/string>/.exec(xml)?.[1] ?? null;
  } catch {
    return null;
  }
}

const quiet = async (exec: Exec, cmd: string, args: string[]): Promise<void> => {
  await exec(cmd, args).catch(() => undefined);
};

/** Where an applet is built before it's swapped in. osacompile picks the output type from the extension. */
export const appletStaging = (app: string): string => path.join(path.dirname(app), `.${path.basename(app, '.app')}.staging.app`);

/** Compiles the applet, makes it a background app that handles `scheme`, and registers it with Launch Services. */
export async function installApplet(spec: AppletSpec, exec: Exec): Promise<void> {
  if ((await exists(spec.app)) && (await bundleId(spec.app)) !== spec.id) {
    throw new Error(`${spec.app} exists and is not the ${spec.name} app; move it away first.`);
  }
  await fs.mkdir(path.dirname(spec.app), { recursive: true });
  // Built beside the target, then swapped in, so a failure never leaves half an app.
  const staging = appletStaging(spec.app);
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-applet-'));
  try {
    await fs.rm(staging, { recursive: true, force: true });
    const source = path.join(scratch, 'applet.applescript');
    await fs.writeFile(source, spec.source);
    await exec('osacompile', ['-o', staging, source]);

    const plist = path.join(staging, 'Contents', 'Info.plist');
    const urlTypes = [{ CFBundleURLName: spec.name, CFBundleURLSchemes: [spec.scheme] }];
    await exec('plutil', ['-replace', 'CFBundleIdentifier', '-string', spec.id, plist]);
    // osacompile names the bundle after the staging folder; browsers show this name when they ask to open a link.
    await exec('plutil', ['-replace', 'CFBundleName', '-string', spec.name, plist]);
    await exec('plutil', ['-replace', 'CFBundleDisplayName', '-string', spec.name, plist]);
    await exec('plutil', ['-replace', 'CFBundleURLTypes', '-json', JSON.stringify(urlTypes), plist]);
    await exec('plutil', ['-replace', 'LSUIElement', '-bool', 'YES', plist]);
    // Editing Info.plist breaks osacompile's signature; an ad-hoc one keeps Launch Services happy.
    await quiet(exec, 'codesign', ['--force', '--sign', '-', staging]);

    await fs.rm(spec.app, { recursive: true, force: true });
    await fs.rename(staging, spec.app);
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
    await fs.rm(scratch, { recursive: true, force: true });
  }
  await quiet(exec, LSREGISTER, ['-f', spec.app]);
}

/** Unregisters the applet and moves it to the Trash. Resolves false when there was none. */
export async function removeApplet({ app, id }: { app: string; id: string }, exec: Exec, trash: string = path.join(os.homedir(), '.Trash')): Promise<boolean> {
  if ((await bundleId(app)) !== id) return false;
  await quiet(exec, LSREGISTER, ['-u', app]);
  await fs.mkdir(trash, { recursive: true });
  let target = path.join(trash, path.basename(app));
  if (await exists(target)) target = path.join(trash, `${path.basename(app, '.app')} ${Date.now()}.app`);
  await fs.rename(app, target);
  return true;
}

// ---------------------------------------------------------------------------
// Link schemes on Windows: HKCU\Software\Classes + a hidden VBScript
// ---------------------------------------------------------------------------

/** A VBScript string literal. */
export const vbsString = (text: string): string => `"${text.replaceAll('"', '""')}"`;

/** Only plain scheme links (letters, digits, `/ . _ -`) reach the command line, so nothing in one is special to cmd. */
export const SAFE_LINK_PATTERN = '^[a-z-]+://[A-Za-z0-9/._-]*$';

/**
 * A VBScript that runs `node script ...args` with no window, with the baked env, appending to `log`.
 * With `passLink`, the link it was opened with goes last, and any link that isn't plain is refused
 * (the script parses it again).
 */
export function vbsLauncher({ node, script, args = [], env, log, passLink = false }: {
  node: string; script: string; args?: string[]; env: NodeJS.ProcessEnv; log: string; passLink?: boolean;
}): string {
  // Inside a VBScript string, "" is one quote character.
  const quoted = (value: string) => `""${value.replaceAll('"', '')}""`;
  const argv = [node, '--disable-warning=ExperimentalWarning', script, ...args].map(quoted).join(' ');
  // cmd /c "<argv> ["<link>"] >> "<log>" 2>&1": cmd strips the outer pair of quotes.
  const head = `"cmd /c ""${argv}`;
  const linkPart = passLink ? ` " & Chr(34) & link & Chr(34) & "` : '';
  const tail = ` >> ${quoted(log)} 2>&1"""`;
  const lines = [
    `' Written by pnpm run install-local. Runs ${path.win32.basename(script)} without a window.`,
    'Option Explicit',
    'Dim sh, env, link, re, cmd',
    'Set sh = CreateObject("WScript.Shell")',
    'Set env = sh.Environment("PROCESS")',
    ...bakedEnv(env, ';').map(([key, value]) => `env(${vbsString(key)}) = ${vbsString(value)}`),
    'link = ""',
    ...(passLink
      ? [
          'If WScript.Arguments.Count > 0 Then link = WScript.Arguments(0)',
          'Set re = New RegExp',
          `re.Pattern = ${vbsString(SAFE_LINK_PATTERN)}`,
          'If Not re.Test(link) Then WScript.Quit 1',
        ]
      : []),
    `cmd = ${head}${linkPart}${tail}`,
    'sh.Run cmd, 0, False',
    '',
  ];
  return lines.join('\r\n');
}

const classesKey = (scheme: string): string => `HKCU\\Software\\Classes\\${scheme}`;

/** The `reg` calls that make `scheme:` links run `wscript.exe vbs "<link>"`. No admin rights needed. */
export function registerSchemeCalls({ scheme, label, vbs, systemRoot = process.env.SystemRoot || 'C:\\Windows' }: {
  scheme: string; label: string; vbs: string; systemRoot?: string;
}): string[][] {
  const wscript = path.win32.join(systemRoot, 'System32', 'wscript.exe');
  const key = classesKey(scheme);
  return [
    ['add', key, '/ve', '/d', `URL:${label}`, '/f'],
    ['add', key, '/v', 'URL Protocol', '/d', '', '/f'],
    ['add', `${key}\\shell\\open\\command`, '/ve', '/d', `"${wscript}" //B "${vbs}" "%1"`, '/f'],
  ];
}

export const unregisterSchemeCall = (scheme: string): string[] => ['delete', classesKey(scheme), '/f'];

// ---------------------------------------------------------------------------
// Windows: running inside an app package (MSIX), such as the Claude desktop app
// ---------------------------------------------------------------------------
//
// Commands that the Claude desktop app runs on Windows run inside its MSIX package. Windows sends their
// writes to AppData and to HKCU\Software\Classes into a private copy that only that package sees. So a
// link handler installed from there looks fine from inside, while Chrome, which runs outside the package,
// sees no handler at all. Anything Explorer starts runs outside the package, so the installer reruns itself
// through explorer.exe.

/** Asks Windows for this process's package name: GetCurrentPackageFullName fails with 15700 outside a package. */
export const PACKAGE_NAME_SCRIPT = [
  "$sig = '[DllImport(\"kernel32.dll\", CharSet = CharSet.Unicode)] public static extern int GetCurrentPackageFullName(ref int length, System.Text.StringBuilder name);'",
  '$k = Add-Type -MemberDefinition $sig -Name Package -Namespace DesignCuration -PassThru',
  '$n = 0',
  'if ($k::GetCurrentPackageFullName([ref]$n, $null) -ne 15700) { $b = New-Object System.Text.StringBuilder $n; [void]$k::GetCurrentPackageFullName([ref]$n, $b); $b.ToString() }',
].join('; ');

/**
 * The app package this process runs inside on Windows, or null outside one. Two signs, either is enough:
 * a probe file written to AppData turns up in a package's LocalCache, or Windows reports a package name.
 */
export async function windowsPackage({ env = process.env, home = os.homedir(), exec }: {
  env?: NodeJS.ProcessEnv; home?: string; exec: Exec;
}): Promise<string | null> {
  const roaming = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const dir = path.join(roaming, APP_NAME);
  const probe = `.package-probe-${process.pid}-${Date.now()}`;
  try {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, probe), '');
    const packages = path.join(local, 'Packages');
    for (const name of await fs.readdir(packages).catch(() => [] as string[])) {
      if (await exists(path.join(packages, name, 'LocalCache', 'Roaming', APP_NAME, probe))) return name;
    }
  } catch {
    // Can't tell from the files; ask Windows instead.
  } finally {
    await fs.rm(path.join(dir, probe), { force: true }).catch(() => undefined);
  }
  try {
    const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PACKAGE_NAME_SCRIPT]);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/** The line a rerun writes last to its log, with its exit code. */
export const RERUN_EXIT_MARK = '::design-curation-exit';

/** A .cmd that runs `node script ...args` with the baked env, sending all output to `log` and ending it with the exit code. */
export function rerunScript({ node, script, args, env, log }: {
  node: string; script: string; args: string[]; env: NodeJS.ProcessEnv; log: string;
}): string {
  const plain = (value: string) => value.replaceAll('"', '');
  const argv = [node, '--disable-warning=ExperimentalWarning', script, ...args].map(arg => `"${plain(arg)}"`).join(' ');
  return [
    '@echo off',
    `title ${APP_NAME} installer`,
    `echo Setting up ${APP_NAME}. This window closes by itself when it's done.`,
    // %% is one % inside a .cmd file.
    ...bakedEnv(env, ';').map(([key, value]) => `set "${key}=${plain(value).replaceAll('%', '%%')}"`),
    `${argv} > "${plain(log)}" 2>&1`,
    `>> "${plain(log)}" echo ${RERUN_EXIT_MARK} %ERRORLEVEL%`,
    '',
  ].join('\r\n');
}
