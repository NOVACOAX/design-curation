import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { downloadVideo, CaptureError } from '../../src/capture/video.ts';
import { captureWhatships } from '../../src/capture/whatships.ts';
import { probe } from '../../src/capture/media.ts';
import { createRef, readRef } from '../../src/core/refStore.ts';

// Network tests: run with `pnpm test:smoke`.
const SLOW = 120_000;
// "Me at the zoo": the first YouTube video, 19 seconds, stable since 2005.
const YOUTUBE_URL = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
const WHATSHIPS_URL = 'https://whatships.com/videos/figma-3d-transforms/';

let lib: string;

beforeEach(async () => {
  lib = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-smoke-'));
  process.env.DC_LIBRARY_DIR = lib;
});

afterEach(async () => {
  delete process.env.DC_LIBRARY_DIR;
  await fs.rm(lib, { recursive: true, force: true });
});

describe('capture smoke (network)', () => {
  test('captureWhatships produces a playable mp4', async () => {
    const ref = await createRef({
      category: 'motion',
      source: { kind: 'link', platform: 'whatships', url: WHATSHIPS_URL },
    });
    const { videoFile, meta } = await captureWhatships({ url: WHATSHIPS_URL, dir: ref.dir });
    expect(meta.title).toBe('Figma — 3D Transforms');
    const info = await probe(videoFile);
    expect(info.hasVideo).toBe(true);
    expect(info.duration).toBeGreaterThan(5);
    expect(meta.original_post).toMatch(/^https:\/\/x\.com\/figma\/status\//);
  }, SLOW);

  test('downloadVideo fetches a short public YouTube video', async ctx => {
    const refDir = path.join(lib, 'yt');
    try {
      const { file, info } = await downloadVideo(YOUTUBE_URL, refDir, {});
      expect(path.basename(file)).toBe('video.mp4');
      expect((await probe(file)).hasVideo).toBe(true);
      expect(info.title).toBeTruthy();
    } catch (error) {
      if (error instanceof CaptureError && error.kind === 'signin') {
        ctx.skip(`YouTube asked yt-dlp to sign in from this network: ${error.message}`);
      }
      throw error;
    }
  }, SLOW);
});
