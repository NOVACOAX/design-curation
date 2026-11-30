import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  browserDataDirs, extensionLoaded, extensionsPage, nextSteps,
} from '../../scripts/install-local.ts';
import { PACKAGE_NAME_SCRIPT, RERUN_EXIT_MARK, rerunScript, windowsPackage } from '../../scripts/platform.ts';
import type { Exec } from '../../scripts/setup.ts';

let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-install-local-'));
});
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

const noPowerShell: Exec = async () => ({ stdout: '', stderr: '' });

test('windowsPackage spots AppData writes that land in a package\'s LocalCache', async () => {
  // Inside an MSIX package, Windows sends AppData\Roaming writes to Packages\<name>\LocalCache\Roaming.
  const redirected = path.join(tmp, 'Local', 'Packages', 'Claude_abc123', 'LocalCache', 'Roaming');
  await fs.mkdir(redirected, { recursive: true });
  await fs.symlink(redirected, path.join(tmp, 'Roaming'));
  const exec = vi.fn(noPowerShell);

  const name = await windowsPackage({ env: { APPDATA: path.join(tmp, 'Roaming'), LOCALAPPDATA: path.join(tmp, 'Local') }, exec });

  expect(name).toBe('Claude_abc123');
  expect(exec).not.toHaveBeenCalled();
  expect(await fs.readdir(path.join(redirected, 'Design Curation'))).toEqual([]);
});

test('windowsPackage is null outside a package, even beside an old packaged install', async () => {
  // A copy left by an earlier run inside the package doesn't count: only this run's probe does.
  await fs.mkdir(path.join(tmp, 'Local', 'Packages', 'Claude_abc123', 'LocalCache', 'Roaming', 'Design Curation'), { recursive: true });
  await fs.writeFile(path.join(tmp, 'Local', 'Packages', 'Claude_abc123', 'LocalCache', 'Roaming', 'Design Curation', 'start.vbs'), '');
  const exec = vi.fn(noPowerShell);

  expect(await windowsPackage({ env: { APPDATA: path.join(tmp, 'Roaming'), LOCALAPPDATA: path.join(tmp, 'Local') }, exec })).toBeNull();
  expect(exec).toHaveBeenCalledWith('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PACKAGE_NAME_SCRIPT]);
  expect(await fs.readdir(path.join(tmp, 'Roaming', 'Design Curation'))).toEqual([]);
});

test('windowsPackage falls back to the name Windows reports', async () => {
  const exec: Exec = async () => ({ stdout: 'Claude_1.0.0.0_x64__abc123\r\n', stderr: '' });
  expect(await windowsPackage({ env: { APPDATA: path.join(tmp, 'Roaming'), LOCALAPPDATA: path.join(tmp, 'Local') }, exec }))
    .toBe('Claude_1.0.0.0_x64__abc123');
  const failing: Exec = async () => {
    throw new Error('powershell.exe ENOENT');
  };
  expect(await windowsPackage({ env: { APPDATA: path.join(tmp, 'Roaming'), LOCALAPPDATA: path.join(tmp, 'Local') }, exec: failing })).toBeNull();
});

test('rerunScript runs the installer with the baked env and ends its log with the exit code', () => {
  const script = rerunScript({
    node: 'C:\\Program Files\\nodejs\\node.exe',
    script: 'C:\\Users\\Jane Doe\\design-curation\\scripts\\install-local.ts',
    args: ['--outside-package', '--no-open'],
    env: { PATH: 'C:\\Windows;C:\\Tools\\100%', DC_LIBRARY_DIR: 'D:\\Refs', HOME: 'ignored' },
    log: 'C:\\Users\\Jane Doe\\design-curation\\.install-local.log',
  });
  expect(script.split('\r\n')).toEqual([
    '@echo off',
    'title Design Curation installer',
    'echo Setting up Design Curation. This window closes by itself when it\'s done.',
    'set "PATH=C:\\Windows;C:\\Tools\\100%%"',
    'set "DC_LIBRARY_DIR=D:\\Refs"',
    '"C:\\Program Files\\nodejs\\node.exe" "--disable-warning=ExperimentalWarning" "C:\\Users\\Jane Doe\\design-curation\\scripts\\install-local.ts" "--outside-package" "--no-open" > "C:\\Users\\Jane Doe\\design-curation\\.install-local.log" 2>&1',
    `>> "C:\\Users\\Jane Doe\\design-curation\\.install-local.log" echo ${RERUN_EXIT_MARK} %ERRORLEVEL%`,
    '',
  ]);
});

test('extensionLoaded finds the unpacked extension in any browser profile', async () => {
  const dir = path.join(tmp, 'repo', 'extension', 'dist');
  const chrome = path.join(tmp, 'Chrome');
  await fs.mkdir(path.join(chrome, 'Profile 2'), { recursive: true });
  await fs.mkdir(path.join(chrome, 'Default'), { recursive: true });
  await fs.writeFile(path.join(chrome, 'Default', 'Secure Preferences'), '{ half-written');
  await fs.writeFile(path.join(chrome, 'Profile 2', 'Secure Preferences'), JSON.stringify({
    extensions: { settings: { abc: { path: '/elsewhere' }, def: { path: `${dir}/` } } },
  }));

  expect(await extensionLoaded(dir, [path.join(tmp, 'Missing'), chrome])).toBe(true);
  expect(await extensionLoaded(path.join(tmp, 'other'), [chrome])).toBe(false);
});

test('browserDataDirs covers Chrome, Edge and Brave on each platform', () => {
  expect(browserDataDirs('darwin', {}, '/Users/you')).toEqual([
    '/Users/you/Library/Application Support/Google/Chrome',
    '/Users/you/Library/Application Support/Microsoft Edge',
    '/Users/you/Library/Application Support/BraveSoftware/Brave-Browser',
  ]);
  expect(browserDataDirs('win32', { LOCALAPPDATA: 'C:\\L' }, 'C:\\U')).toEqual([
    'C:\\L\\Google\\Chrome\\User Data',
    'C:\\L\\Microsoft\\Edge\\User Data',
    'C:\\L\\BraveSoftware\\Brave-Browser\\User Data',
  ]);
});

test('the steps include loading the extension from its folder in the right browser', () => {
  const edge = { name: 'Microsoft Edge', path: 'C:\\edge.exe' };
  const steps = nextSteps('win32', edge, 'C:\\Users\\Jane\\design-curation\\extension\\dist');
  expect(steps).toContain('edge://extensions');
  expect(steps).toContain('C:\\Users\\Jane\\design-curation\\extension\\dist');
  expect(steps).toContain('Windows support is new and untested');
  expect(extensionsPage(null)).toBe('chrome://extensions');
  expect(extensionsPage({ name: 'Brave Browser', path: '/b' })).toBe('brave://extensions');

  const mac = nextSteps('darwin', { name: 'Google Chrome', path: '/c' }, '/Users/you/design-curation/extension/dist');
  expect(mac).toContain('chrome://extensions');
  expect(mac).toContain('⌘⇧G');
  expect(mac).not.toContain('Windows support');
});
