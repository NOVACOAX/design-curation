import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { CAPTURE_TIMEOUTS } from '../core/config.ts';
import { refFiles, writeRef } from '../core/refStore.ts';
import type { Ref } from '../core/refStore.ts';
import { CaptureError } from './video.ts';

export type WhatshipsMeta = {
  title: string;
  company?: string;
  category?: string;
  tags: string[];
  original_post?: string;
  author?: string;
  videoUrl?: string;
  duration?: number;
};

const USER_AGENT = 'Mozilla/5.0 (compatible; design-curation/0.1)';

function decodeEntities(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function mdField(markdown: string, label: string): string | undefined {
  const m = new RegExp(`^-\\s*${label}:\\s*(.+?)\\s*$`, 'mi').exec(markdown);
  return m?.[1];
}

function parseDuration(text: string | undefined): number | undefined {
  const m = /^(?:(\d+):)?(\d+):(\d{2})$/.exec(text ?? '');
  if (!m) return undefined;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/** Pulls launch-video details from the directory page (HTML) and its markdown twin. */
export function parseWhatships(html: string, markdown: string): WhatshipsMeta {
  const decoded = decodeEntities(html);

  const title =
    /^#\s+(.+?)\s*$/m.exec(markdown)?.[1] ??
    /<title>([^<]+?)(?:\s+—\s+Product launch video)?\s*\|\s*What Ships<\/title>/.exec(decoded)?.[1] ??
    'Untitled';

  const tagsText = mdField(markdown, 'Tags');
  const author = /^-\s*Author:\s*\[([^\]]+)\]/mi.exec(markdown)?.[1] ?? mdField(markdown, 'Author');
  // The raw `https://video.twimg.com/...mp4` only; the proxy form is percent-encoded and never matches.
  const videoUrl = /https:\/\/video\.twimg\.com\/[^"'\s<>\\]+?\.mp4/.exec(decoded)?.[0];

  return {
    title,
    company: mdField(markdown, 'Company'),
    category: mdField(markdown, 'Category'),
    tags: tagsText ? tagsText.split(',').map(t => t.trim()).filter(Boolean) : [],
    original_post: mdField(markdown, 'Original X post'),
    author,
    videoUrl,
    duration: parseDuration(mdField(markdown, 'Duration')),
  };
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

async function fetchText(url: string, accept: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: accept },
      signal: AbortSignal.timeout(CAPTURE_TIMEOUTS.whatshipsPageMs),
    });
  } catch (error) {
    if (isTimeout(error)) throw new CaptureError('other', `whatships timed out loading ${url}`);
    throw error;
  }
  if (!res.ok) throw new CaptureError('unavailable', `whatships returned HTTP ${res.status} for ${url}`);
  return res.text();
}

export async function captureWhatships(ref: Ref): Promise<{ videoFile: string; meta: WhatshipsMeta }> {
  const url = ref.fm.source.url;
  if (!url) throw new CaptureError('other', 'This ref has no whatships URL');

  const [html, markdown] = await Promise.all([
    fetchText(url, 'text/html'),
    fetchText(url, 'text/markdown'),
  ]);
  const meta = parseWhatships(html, markdown);
  if (!meta.videoUrl) throw new CaptureError('no_video', 'No video URL found on the whatships page');

  const sourceDir = refFiles(ref).source;
  await fs.mkdir(sourceDir, { recursive: true });
  const videoFile = path.join(sourceDir, 'video.mp4');
  const partFile = `${videoFile}.part`;

  try {
    const res = await fetch(meta.videoUrl, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(CAPTURE_TIMEOUTS.whatshipsVideoMs),
    });
    if (!res.ok || !res.body) {
      throw new CaptureError('unavailable', `Video download returned HTTP ${res.status}`);
    }
    await pipeline(Readable.fromWeb(res.body as never), createWriteStream(partFile));
    await fs.rename(partFile, videoFile);
  } catch (error) {
    await fs.rm(partFile, { force: true });
    if (isTimeout(error)) throw new CaptureError('other', 'whatships video download timed out');
    throw error;
  }

  if (meta.original_post) ref.fm.source.original_post = meta.original_post;
  if (meta.author) ref.fm.source.author = meta.author;
  await writeRef(ref);
  return { videoFile, meta };
}
