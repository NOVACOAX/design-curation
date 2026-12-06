import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import sharp from 'sharp';
import { startSiteServer } from './siteServer.ts';
import type { Ref } from '../../src/core/refStore.ts';

const mock = vi.hoisted(() => ({
  download: null as null | ((url: string, dir: string, opts: { cookiesFile?: string }) => Promise<unknown>),
  cookiesSeen: '' as string,
}));

vi.mock('../../src/capture/video.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/capture/video.ts')>();
  return {
    ...actual,
    downloadVideo: async (url: string, dir: string, opts: { cookiesFile?: string }) => {
      if (opts.cookiesFile) mock.cookiesSeen = await fs.readFile(opts.cookiesFile, 'utf8');
      return mock.download!(url, dir, opts);
    },
  };
});

const { captureSocial } = await import('../../src/capture/social.ts');
const { CaptureError } = await import('../../src/capture/video.ts');
const { createRef, readRef } = await import('../../src/core/refStore.ts');

let server: Server;
let base: string;
let root: string;
const savedEnv = { lib: process.env.DC_LIBRARY_DIR, profile: process.env.DC_PROFILE_DIR };

beforeAll(async () => {
  ({ server, base } = await startSiteServer());
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-social-'));
  process.env.DC_PROFILE_DIR = path.join(root, 'profile');
});

beforeEach(async () => {
  process.env.DC_LIBRARY_DIR = await fs.mkdtemp(path.join(root, 'lib-'));
  mock.cookiesSeen = '';
});

afterAll(async () => {
  server.close();
  for (const [key, value] of [['DC_LIBRARY_DIR', savedEnv.lib], ['DC_PROFILE_DIR', savedEnv.profile]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await fs.rm(root, { recursive: true, force: true });
});

const newRef = (page: string) =>
  createRef({ category: 'graphic', source: { kind: 'link', platform: 'pinterest', url: `${base}/${page}` } });
const target = (ref: Ref) => ({ url: ref.fm.source.url!, dir: ref.dir });

describe('captureSocial', () => {
  test('a downloaded video wins and no browser page is opened', async () => {
    mock.download = async (_url, dir) => ({ file: path.join(dir, 'source', 'video.mp4'), info: {} });
    const ref = await newRef('post.html');
    const r = await captureSocial(target(ref));
    expect(r).toEqual({ signinNeeded: false, videoFile: path.join(ref.dir, 'source', 'video.mp4'), imageFiles: [] });
    expect(mock.cookiesSeen).toMatch(/^# Netscape HTTP Cookie File/);
  }, 30_000);

  test('a downloaded video returns the yt-dlp title and uploader', async () => {
    mock.download = async (_url, dir) => ({
      file: path.join(dir, 'source', 'video.mp4'),
      info: { title: 'A post about type', uploader: '@studio' },
    });
    const ref = await newRef('post.html');
    const r = await captureSocial(target(ref));
    expect(r).toEqual({
      signinNeeded: false,
      videoFile: path.join(ref.dir, 'source', 'video.mp4'),
      imageFiles: [],
      title: 'A post about type',
      uploader: '@studio',
    });
  }, 30_000);

  test('yt-dlp asking for a login → signinNeeded', async () => {
    mock.download = async () => { throw new CaptureError('signin', 'login required'); };
    expect(await captureSocial(target(await newRef('post.html')))).toEqual({ signinNeeded: true, imageFiles: [] });
  }, 30_000);

  test('other yt-dlp failures are rethrown', async () => {
    mock.download = async () => { throw new CaptureError('unavailable', 'gone'); };
    await expect(captureSocial(target(await newRef('post.html')))).rejects.toThrow('gone');
  }, 30_000);

  test('no video → saves og:image and large article images, returns author and title', async () => {
    mock.download = async () => { throw new CaptureError('no_video', 'No video formats found'); };
    const ref = await newRef('post.html');
    const r = await captureSocial(target(ref));
    expect(r.signinNeeded).toBe(false);
    expect(r.videoFile).toBeUndefined();
    // og:image (cover.png) first, then wide.png; cover.png isn't repeated; small.png and the image outside main are skipped.
    expect(r.imageFiles.map(f => path.basename(f))).toEqual(['image-01.png', 'image-02.png']);
    const widths = await Promise.all(r.imageFiles.map(async f => (await sharp(f).metadata()).width));
    expect(widths).toEqual([800, 900]);
    for (const f of r.imageFiles) expect(path.dirname(f)).toBe(path.join(ref.dir, 'source'));

    expect(r.uploader).toBe('Ada Designer');
    expect(r.title).toBe('Warm editorial grid');
    // Recording them is the pipeline's job, so the ref itself is untouched.
    expect((await readRef(ref.fm.id)).fm.title).toBe('Untitled');
  }, 60_000);

  test('no video on a login page → signinNeeded and nothing saved', async () => {
    mock.download = async () => { throw new CaptureError('no_video', 'No video formats found'); };
    const ref = await newRef('gated.html');
    expect(await captureSocial(target(ref))).toEqual({ signinNeeded: true, imageFiles: [] });
    expect((await fs.readdir(path.join(ref.dir, 'source'))).filter(n => n.startsWith('image-'))).toEqual([]);
  }, 30_000);
});
