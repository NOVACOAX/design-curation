import { expect, test } from 'vitest';
import {
  SAFE_LINK_PATTERN, appDirs, backgroundCommand, bakedEnv, browserCandidates, cleanPath, cmdQuote, needsShell, openUrlCommand,
  registerSchemeCalls, shellArgs, unregisterSchemeCall, vbsLauncher,
} from '../../scripts/platform.ts';
import { installedAppCandidates } from '../../scripts/install-local.ts';

test('appDirs follows each platform\'s conventions', () => {
  expect(appDirs('darwin', {}, '/Users/you')).toEqual({
    support: '/Users/you/Library/Application Support/Design Curation',
    logs: '/Users/you/Library/Logs/Design Curation',
  });
  expect(appDirs('win32', { APPDATA: 'C:\\Users\\Jane\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\Jane\\AppData\\Local' }, 'C:\\Users\\Jane')).toEqual({
    support: 'C:\\Users\\Jane\\AppData\\Roaming\\Design Curation',
    logs: 'C:\\Users\\Jane\\AppData\\Local\\Design Curation\\Logs',
  });
});

test('only the Windows .cmd shims go through a shell, with their arguments quoted for cmd', () => {
  expect(needsShell('pnpm', 'win32')).toBe(true);
  expect(needsShell('claude', 'win32')).toBe(true);
  expect(needsShell('reg', 'win32')).toBe(false);
  expect(needsShell('pnpm', 'darwin')).toBe(false);
  expect(cmdQuote('C:\\Users\\Jane Doe\\dc\\src\\mcp\\main.ts')).toBe('"C:\\Users\\Jane Doe\\dc\\src\\mcp\\main.ts"');
  expect(cmdQuote('plain')).toBe('plain');
  expect(cmdQuote('say "hi"')).toBe('"say ""hi"""');
  expect(shellArgs('claude', ['mcp', 'add', 'a b'], 'win32')).toEqual(['mcp', 'add', '"a b"']);
  expect(shellArgs('claude', ['mcp', 'add', 'a b'], 'darwin')).toEqual(['mcp', 'add', 'a b']);
});

test('cleanPath drops what pnpm run adds, and repeats', () => {
  expect(cleanPath('/repo/node_modules/.bin:/opt/homebrew/bin:/usr/bin:/opt/homebrew/bin', ':')).toBe('/opt/homebrew/bin:/usr/bin');
  expect(cleanPath('C:\\dc\\node_modules\\.bin;C:\\ffmpeg\\bin', ';')).toBe('C:\\ffmpeg\\bin');
  expect(bakedEnv({ PATH: '/a:/a', DC_LIBRARY_DIR: '/lib', HOME: '/h' }, ':')).toEqual([['PATH', '/a'], ['DC_LIBRARY_DIR', '/lib']]);
});

test('the background command keeps the env, quotes paths and returns at once', () => {
  const command = backgroundCommand({
    node: '/opt/homebrew/bin/node', script: "/Users/you/it's/scripts/start.ts", args: ['--open'],
    env: { PATH: '/opt/homebrew/bin:/usr/bin' }, log: '/Users/you/Library/Logs/Design Curation/starter.log',
  });
  expect(command).toBe(
    "export PATH='/opt/homebrew/bin:/usr/bin'; '/opt/homebrew/bin/node' '--disable-warning=ExperimentalWarning' "
    + "'/Users/you/it'\\''s/scripts/start.ts' '--open' >> '/Users/you/Library/Logs/Design Curation/starter.log' 2>&1 &",
  );
});

test('the Windows launcher runs node hidden and passes only plain links', () => {
  const vbs = vbsLauncher({
    node: 'C:\\Program Files\\nodejs\\node.exe', script: 'C:\\Users\\Jane Doe\\dc\\scripts\\signin-helper.ts',
    env: { PATH: 'C:\\ffmpeg\\bin', DC_LIBRARY_DIR: 'C:\\lib "x"' }, log: 'C:\\logs\\signin.log', passLink: true,
  });
  const lines = vbs.split('\r\n');
  expect(lines).toContain('env("PATH") = "C:\\ffmpeg\\bin"');
  expect(lines).toContain('env("DC_LIBRARY_DIR") = "C:\\lib ""x"""');
  expect(lines).toContain(`re.Pattern = "${SAFE_LINK_PATTERN}"`);
  expect(lines).toContain('If Not re.Test(link) Then WScript.Quit 1');
  expect(lines).toContain(
    'cmd = "cmd /c """"C:\\Program Files\\nodejs\\node.exe"" ""--disable-warning=ExperimentalWarning"" '
    + '""C:\\Users\\Jane Doe\\dc\\scripts\\signin-helper.ts"" " & Chr(34) & link & Chr(34) & " >> ""C:\\logs\\signin.log"" 2>&1"""',
  );
  expect(lines).toContain('sh.Run cmd, 0, False');

  const re = new RegExp(SAFE_LINK_PATTERN);
  expect(re.test('design-curation-signin://ref/12')).toBe(true);
  expect(re.test('design-curation-signin://ref/1" & calc')).toBe(false);
  expect(re.test('design-curation-signin://ref/%PATH%')).toBe(false);

  const starter = vbsLauncher({ node: 'node.exe', script: 'start.ts', env: {}, log: 'l.log' });
  expect(starter).not.toContain('Arguments');
});

test('link schemes are registered per user, and removed', () => {
  expect(registerSchemeCalls({ scheme: 'design-curation-start', label: 'Design Curation Starter', vbs: 'C:\\A\\start.vbs', systemRoot: 'C:\\Windows' })).toEqual([
    ['add', 'HKCU\\Software\\Classes\\design-curation-start', '/ve', '/d', 'URL:Design Curation Starter', '/f'],
    ['add', 'HKCU\\Software\\Classes\\design-curation-start', '/v', 'URL Protocol', '/d', '', '/f'],
    ['add', 'HKCU\\Software\\Classes\\design-curation-start\\shell\\open\\command', '/ve', '/d', '"C:\\Windows\\System32\\wscript.exe" //B "C:\\A\\start.vbs" "%1"', '/f'],
  ]);
  expect(unregisterSchemeCall('design-curation-start')).toEqual(['delete', 'HKCU\\Software\\Classes\\design-curation-start', '/f']);
});

test('the app opens in a Chromium browser that can install it', () => {
  const chrome = { name: 'Google Chrome', path: '/Applications/Google Chrome.app' };
  expect(openUrlCommand('http://127.0.0.1:4637/', chrome, 'darwin')).toEqual(['open', ['-a', '/Applications/Google Chrome.app', 'http://127.0.0.1:4637/']]);
  expect(openUrlCommand('http://127.0.0.1:4637/', null, 'darwin')).toEqual(['open', ['http://127.0.0.1:4637/']]);
  expect(openUrlCommand('http://x/', { name: 'Microsoft Edge', path: 'C:\\Edge\\msedge.exe' }, 'win32')).toEqual(['C:\\Edge\\msedge.exe', ['http://x/']]);
  expect(browserCandidates('darwin', {}, '/Users/you')[0]).toEqual(chrome);
  const win = browserCandidates('win32', { ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\Jane\\AppData\\Local' });
  expect(win.map(browser => browser.path)).toContain('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
  expect(win.map(browser => browser.path)).toContain('C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe');
});

test('an installed app is found where Chrome and Edge put it', () => {
  expect(installedAppCandidates('darwin', {}, '/Users/you')).toContain('/Users/you/Applications/Chrome Apps.localized/Design Curation.app');
  expect(installedAppCandidates('win32', { APPDATA: 'C:\\R' }, 'C:\\U')).toContain('C:\\R\\Microsoft\\Windows\\Start Menu\\Programs\\Chrome Apps\\Design Curation.lnk');
});
