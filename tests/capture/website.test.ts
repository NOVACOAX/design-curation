import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import sharp from 'sharp';
import { captureWebsite, scrollSecondsFor } from '../../src/capture/website.ts';
import { extractFrames, probe } from '../../src/capture/media.ts';
import type { StylesJson } from '../../src/capture/browser.ts';
import { startSiteServer } from './siteServer.ts';

let server: Server;
let base: string;
let root: string;
let refDir: string;
let refDir2: string;

const savedEnv = { lib: process.env.DC_LIBRARY_DIR, profile: process.env.DC_PROFILE_DIR };

beforeAll(async () => {
  ({ server, base } = await startSiteServer());
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-website-'));
  process.env.DC_LIBRARY_DIR = path.join(root, 'library');
  process.env.DC_PROFILE_DIR = path.join(root, 'profile');
  refDir = path.join(root, 'ref-one');
  refDir2 = path.join(root, 'ref-two');
});

afterAll(async () => {
  server.close();
  process.env.DC_LIBRARY_DIR = savedEnv.lib;
  process.env.DC_PROFILE_DIR = savedEnv.profile;
  if (savedEnv.lib === undefined) delete process.env.DC_LIBRARY_DIR;
  if (savedEnv.profile === undefined) delete process.env.DC_PROFILE_DIR;
  await fs.rm(root, { recursive: true, force: true });
});

describe('scrollSecondsFor', () => {
  test('a taller page gets a longer recording, at the same pace', () => {
    expect(scrollSecondsFor(900 + 9000)).toBe(20);
    expect(scrollSecondsFor(900 + 18_000)).toBe(40);
  });

  test('a page that barely scrolls still gets a few seconds', () => {
    expect(scrollSecondsFor(900)).toBe(6);
    expect(scrollSecondsFor(500)).toBe(6);
    expect(scrollSecondsFor(1200)).toBe(6);
  });

  test('an extremely tall page stops at two minutes', () => {
    expect(scrollSecondsFor(500_000)).toBe(120);
  });
});

describe('captureWebsite', () => {
  test('captureWebsite writes all captures and real styles', async () => {
    const r = await captureWebsite(`${base}/index.html`, refDir);
    expect(r.signinNeeded).toBe(false);
    for (const f of ['desktop.png', 'tablet.png', 'mobile.png', 'full-page.png', 'scroll.mp4', 'styles.json', 'page.md']) {
      expect(existsSync(path.join(refDir, 'capture', f)), f).toBe(true);
    }
    // Nothing else is left behind in capture/ (the webm is converted, then removed).
    expect(readdirSync(path.join(refDir, 'capture')).sort()).toEqual(
      ['desktop.png', 'full-page.png', 'mobile.png', 'page.md', 'scroll.mp4', 'styles.json', 'tablet.png'],
    );

    const s = JSON.parse(readFileSync(path.join(refDir, 'capture/styles.json'), 'utf8')) as StylesJson;
    expect(s.fonts.find(f => f.role === 'h1')!.family).toMatch(/Fixture Serif/);
    expect(s.fonts.find(f => f.role === 'h1')!.size).toBe('72px');
    expect(s.fonts.map(f => f.role)).toEqual(expect.arrayContaining(['h1', 'h2', 'h3', 'body', 'button', 'nav', 'label']));
    expect(s.loaded_faces.some(face => face.startsWith('Fixture Serif'))).toBe(true);
    expect(s.colours.map(c => c.hex)).toContain('#F3EEE6');
    const background = s.colours.filter(c => c.role === 'background');
    expect(background[0]!.hex).toBe('#F3EEE6');
    expect(s.colours.find(c => c.role === 'text')!.hex).toBe('#1B1712');
    expect(s.colours.filter(c => c.role === 'border').map(c => c.hex)).toContain('#CFC6B8');
    expect(s.colours.every(c => /^#[0-9A-F]{6}$/.test(c.hex))).toBe(true);
  }, 60_000);

  test('screenshots have the requested sizes and the video plays', async () => {
    const dim = async (name: string) => {
      const m = await sharp(path.join(refDir, 'capture', name)).metadata();
      return [m.width, m.height];
    };
    expect(await dim('desktop.png')).toEqual([1440, 900]);
    expect(await dim('tablet.png')).toEqual([768, 1024]);
    expect(await dim('mobile.png')).toEqual([390, 844]);
    const [fullWidth, fullHeight] = await dim('full-page.png');
    expect(fullWidth).toBe(1440);
    expect(fullHeight!).toBeGreaterThan(2000);

    const video = await probe(path.join(refDir, 'capture/scroll.mp4'));
    expect(video.hasVideo).toBe(true);
    // A short page gets the shortest recording.
    expect(video.duration).toBeGreaterThan(5);
    expect(video.duration).toBeLessThan(9);
  });

  test('the recording lasts as long as the page needs, counting content that loads on the way down', async () => {
    const dir = path.join(root, 'ref-growing');
    await captureWebsite(`${base}/growing.html`, dir);
    const video = path.join(dir, 'capture/scroll.mp4');
    // 1800px on load, 6300px once scrolled: 5400px down and back at 900px/s is 12s.
    const { duration } = await probe(video);
    expect(duration).toBeGreaterThan(11);
    expect(duration).toBeLessThan(15);

    // Halfway through, the recording is at the real bottom (the blue section).
    const { sparse } = await extractFrames(video, dir, { dense: false });
    const middle = sparse.reduce((a, b) => (Math.abs(b.t - duration / 2) < Math.abs(a.t - duration / 2) ? b : a));
    const { channels } = await sharp(path.join(dir, middle.file)).stats();
    expect(channels[2]!.mean).toBeGreaterThan(200);
    expect(channels[0]!.mean).toBeLessThan(80);
  }, 60_000);

  test('page.md holds the title, headings and paragraphs', () => {
    const md = readFileSync(path.join(refDir, 'capture/page.md'), 'utf8');
    expect(md).toContain('# Fixture Studio');
    expect(md).toContain('Quiet pages, loud type');
    expect(md).toContain('Selected work');
    expect(md).toContain('We draw the grid first');
  });

  test('login wall fixture → signin_needed, no captures written', async () => {
    expect((await captureWebsite(`${base}/login.html`, refDir2)).signinNeeded).toBe(true);
    expect(existsSync(path.join(refDir2, 'capture'))).toBe(false);
  }, 30_000);

  test('a password field on an almost empty page counts as a login wall even without /login in the address', async () => {
    expect((await captureWebsite(`${base}/gated.html`, refDir2)).signinNeeded).toBe(true);
    expect(existsSync(path.join(refDir2, 'capture'))).toBe(false);
  }, 30_000);
});
