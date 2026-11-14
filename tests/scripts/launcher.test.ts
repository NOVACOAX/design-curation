import { afterEach, beforeEach, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  LAUNCHER_ID, cleanPath, hideShim, infoPlist, installLauncher, launcherPaths, launcherScript, removeLauncher, shQuote,
} from '../../scripts/launcher.ts';
import type { LauncherPaths } from '../../scripts/launcher.ts';

let tmp: string;
let p: LauncherPaths;
const calls: string[][] = [];
const exec = async (cmd: string, args: string[]) => {
  calls.push([cmd, ...args]);
  return { stdout: '', stderr: '' };
};

const SHIM_PLIST = (url: string) => `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.google.Chrome.app.abc</string>
  <key>CrAppModeShortcutURL</key><string>${url}</string>
</dict></plist>`;

async function makeShim(dir: string, url = 'http://127.0.0.1:4637/'): Promise<void> {
  await fs.mkdir(path.join(dir, 'Contents', 'Resources'), { recursive: true });
  await fs.writeFile(path.join(dir, 'Contents', 'Info.plist'), SHIM_PLIST(url));
  await fs.writeFile(path.join(dir, 'Contents', 'Resources', 'app.icns'), 'icon');
}

const exists = (file: string) => fs.access(file).then(() => true, () => false);

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-launcher-'));
  p = launcherPaths(path.join(tmp, 'home'), path.join(tmp, 'Applications'));
  await fs.mkdir(path.join(tmp, 'Applications'), { recursive: true });
  calls.length = 0;
});
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

test('launcherPaths puts the launcher in Applications and the Chrome app in a folder Spotlight skips', () => {
  const paths = launcherPaths('/Users/you', '/Applications');
  expect(paths.launcher).toBe('/Applications/Design Curation.app');
  expect(paths.strayShim).toBe('/Users/you/Applications/Chrome Apps.localized/Design Curation.app');
  expect(paths.hiddenShim).toMatch(/\.noindex\/Design Curation\.app$/);
  expect(paths.log).toBe('/Users/you/Library/Logs/Design Curation/server.log');
});

test('shQuote survives spaces and single quotes', () => {
  expect(shQuote("/Users/you/Design Curation/it's")).toBe(`'/Users/you/Design Curation/it'\\''s'`);
});

test('the launcher script bakes in node, PATH and the library settings', () => {
  const script = launcherScript({
    node: '/n/bin/node',
    repo: '/r/Design Curation',
    env: { PATH: '/n/bin:/opt/homebrew/bin', DC_LIBRARY_DIR: '/lib', HOME: '/Users/you' },
  });
  expect(script.startsWith('#!/bin/sh\n')).toBe(true);
  expect(script).toContain(`export PATH='/n/bin:/opt/homebrew/bin'`);
  expect(script).toContain(`export DC_LIBRARY_DIR='/lib'`);
  expect(script).not.toContain('HOME=');
  expect(script).toContain(`exec '/n/bin/node' --disable-warning=ExperimentalWarning '/r/Design Curation/scripts/launch.ts'`);
});

test('cleanPath drops pnpm run entries and repeats', () => {
  expect(cleanPath('/r/node_modules/.bin:/c/pnpm/dist/node-gyp-bin:/n/bin:/opt/homebrew/bin:/n/bin')).toBe('/n/bin:/opt/homebrew/bin');
});

test('infoPlist keeps the launcher out of the Dock', () => {
  const plist = infoPlist();
  expect(plist).toContain('<key>LSUIElement</key>\n  <true/>');
  expect(plist).toContain(`<string>${LAUNCHER_ID}</string>`);
  expect(plist).toContain('<string>Design Curation</string>');
});

test('hideShim moves the Chrome app out of Chrome Apps, replacing an older hidden copy', async () => {
  await makeShim(p.strayShim);
  await makeShim(p.hiddenShim);
  await fs.writeFile(path.join(p.hiddenShim, 'old'), '');
  expect(await hideShim(p)).toBe(true);
  expect(await exists(p.strayShim)).toBe(false);
  expect(await exists(path.join(p.hiddenShim, 'Contents', 'Info.plist'))).toBe(true);
  expect(await exists(path.join(p.hiddenShim, 'old'))).toBe(false);
  // Nothing left to move.
  expect(await hideShim(p)).toBe(false);
});

test('hideShim leaves a same-named Chrome app for another site alone', async () => {
  await makeShim(p.strayShim, 'https://example.com/');
  expect(await hideShim(p)).toBe(false);
  expect(await exists(p.strayShim)).toBe(true);
});

test('installLauncher builds the app, hides the Chrome app and registers both', async () => {
  await makeShim(p.strayShim);
  await installLauncher({ paths: p, node: '/n/node', repo: '/r', env: { PATH: '/bin' }, exec });

  const script = path.join(p.launcher, 'Contents', 'MacOS', 'launch');
  expect((await fs.stat(script)).mode & 0o111).toBeTruthy();
  expect(await fs.readFile(path.join(p.launcher, 'Contents', 'Info.plist'), 'utf8')).toContain(LAUNCHER_ID);
  expect(await fs.readFile(path.join(p.launcher, 'Contents', 'Resources', 'app.icns'), 'utf8')).toBe('icon');
  expect(await exists(p.strayShim)).toBe(false);
  expect(await exists(p.hiddenShim)).toBe(true);
  expect(calls.some(c => c[0] === 'codesign' && c.includes(p.launcher))).toBe(true);
  expect(calls.some(c => c[0].endsWith('lsregister') && c.includes(p.launcher))).toBe(true);
});

test('installLauncher needs the Chrome app installed first', async () => {
  await expect(installLauncher({ paths: p, node: '/n', repo: '/r', env: {}, exec })).rejects.toThrow(/Install the app from Chrome/);
});

test('installLauncher refuses to replace an app that is not the launcher', async () => {
  await makeShim(p.strayShim);
  await makeShim(p.launcher);
  await expect(installLauncher({ paths: p, node: '/n', repo: '/r', env: {}, exec })).rejects.toThrow(/not the Design Curation launcher/);
  expect(await exists(p.strayShim)).toBe(true);
});

test('removeLauncher puts the Chrome app back and moves the launcher to the Trash', async () => {
  await makeShim(p.strayShim);
  await installLauncher({ paths: p, node: '/n', repo: '/r', env: {}, exec });
  await removeLauncher({ paths: p, exec });
  expect(await exists(p.launcher)).toBe(false);
  expect(await exists(path.join(p.trash, 'Design Curation.app'))).toBe(true);
  expect(await exists(p.strayShim)).toBe(true);
  expect(await exists(p.hiddenShim)).toBe(false);
});
