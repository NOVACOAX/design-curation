import { afterAll, beforeEach, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Exec } from '../../scripts/setup.ts';
import {
  START_SCHEME, STARTER_ID, installStarter, removeStarter, starterAppletSource, starterPaths,
} from '../../scripts/starter.ts';
import { START_LINK } from '../../web/src/localServer.ts';

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-starter-'));
afterAll(() => fs.rm(tmp, { recursive: true, force: true }));

const calls: string[][] = [];
/** Stands in for osacompile and plutil, enough for the install to complete. */
const exec: Exec = async (cmd, args) => {
  calls.push([cmd, ...args]);
  if (cmd === 'osacompile') {
    const out = args[args.indexOf('-o') + 1]!;
    await fs.mkdir(path.join(out, 'Contents'), { recursive: true });
    await fs.writeFile(path.join(out, 'Contents', 'Info.plist'), '<plist><dict></dict></plist>');
  }
  if (cmd === 'plutil' && args[1] === 'CFBundleIdentifier') {
    await fs.writeFile(args.at(-1)!, `<plist><dict><key>CFBundleIdentifier</key><string>${args[3]}</string></dict></plist>`);
  }
  return { stdout: '', stderr: '' };
};

beforeEach(() => {
  calls.length = 0;
});

test('the app and the starter agree on the link', () => {
  expect(START_LINK.startsWith(`${START_SCHEME}://`)).toBe(true);
});

test('the starter lives out of the way, in the app support folder', () => {
  const paths = starterPaths({ support: '/Users/you/Library/Application Support/Design Curation', logs: '/Users/you/Library/Logs/Design Curation' }, 'darwin');
  expect(paths.app).toBe('/Users/you/Library/Application Support/Design Curation/Design Curation Starter.app');
  expect(paths.log).toBe('/Users/you/Library/Logs/Design Curation/starter.log');
});

test('a link starts the server; opening the starter by hand also opens the app', () => {
  const source = starterAppletSource({ node: '/n/node', repo: '/r', env: { PATH: '/opt/homebrew/bin' }, log: '/l/starter.log' });
  const [onLink, onRun] = source.split('on run');
  expect(onLink).toContain('on open location theURL');
  expect(onLink).toContain(`'/r/scripts/start.ts' >> '/l/starter.log' 2>&1 &`);
  expect(onLink).toContain(`export PATH='/opt/homebrew/bin';`);
  expect(onLink).not.toContain('--open');
  expect(onRun).toContain(`'/r/scripts/start.ts' '--open'`);
  // The link itself is never put on a command line.
  expect(source).not.toContain('quoted form of theURL');
});

test('on macOS it builds a background applet that handles the start scheme', async () => {
  const paths = starterPaths({ support: path.join(tmp, 'support'), logs: path.join(tmp, 'logs') }, 'darwin');
  await installStarter({ paths, node: '/n/node', repo: '/r', env: {}, exec, platform: 'darwin' });
  const flat = calls.map(call => call.join(' '));
  expect(calls[0]![0]).toBe('osacompile');
  const urlTypes = calls.find(call => call[0] === 'plutil' && call[2] === 'CFBundleURLTypes')!;
  expect(JSON.parse(urlTypes[4]!)).toEqual([{ CFBundleURLName: 'Design Curation Starter', CFBundleURLSchemes: [START_SCHEME] }]);
  expect(flat).toContain(`plutil -replace LSUIElement -bool YES ${path.join(path.dirname(paths.app), '.Design Curation Starter.staging.app', 'Contents', 'Info.plist')}`);
  expect(flat.some(call => call.endsWith(`lsregister -f ${paths.app}`))).toBe(true);
  expect(flat.some(call => call.startsWith('plutil -replace CFBundleName -string Design Curation Starter '))).toBe(true);
  expect(await fs.readFile(path.join(paths.app, 'Contents', 'Info.plist'), 'utf8')).toContain(STARTER_ID);

  const trash = path.join(tmp, 'trash');
  await fs.mkdir(trash, { recursive: true });
  expect(await removeStarter({ paths, exec, platform: 'darwin', trash })).toBe(true);
  expect(await fs.access(path.join(trash, 'Design Curation Starter.app')).then(() => true, () => false)).toBe(true);
  expect(await fs.access(paths.app).then(() => true, () => false)).toBe(false);
});

test('on Windows it writes the hidden launcher and registers the scheme for this user', async () => {
  const paths = { app: '', vbs: path.join(tmp, 'win', 'start.vbs'), log: path.join(tmp, 'win', 'starter.log') };
  await installStarter({ paths, node: 'C:\\node\\node.exe', repo: 'C:\\dc', env: { PATH: 'C:\\ffmpeg' }, exec, platform: 'win32' });
  const vbs = await fs.readFile(paths.vbs, 'utf8');
  expect(vbs).toContain('C:\\dc\\scripts\\start.ts');
  expect(vbs).not.toContain('WScript.Arguments');
  expect(calls.every(call => call[0] === 'reg')).toBe(true);
  expect(calls.map(call => call[2])).toEqual([
    'HKCU\\Software\\Classes\\design-curation-start',
    'HKCU\\Software\\Classes\\design-curation-start',
    'HKCU\\Software\\Classes\\design-curation-start\\shell\\open\\command',
  ]);

  calls.length = 0;
  expect(await removeStarter({ paths, exec, platform: 'win32' })).toBe(true);
  expect(calls).toEqual([['reg', 'delete', 'HKCU\\Software\\Classes\\design-curation-start', '/f']]);
  expect(await fs.access(paths.vbs).then(() => true, () => false)).toBe(false);
});

test('Linux is pointed at the manual route', async () => {
  const paths = { app: '', vbs: '', log: path.join(tmp, 'linux', 'starter.log') };
  await expect(installStarter({ paths, node: 'node', exec, platform: 'linux' })).rejects.toThrow(/macOS and Windows/);
});
