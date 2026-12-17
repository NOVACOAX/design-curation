import { afterEach, beforeEach, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { closeIndex } from '../../src/core/searchIndex.ts';
import { proposeFamily } from '../../src/core/families.ts';
import { addRefItem, createRef, readRef, writeRef, refFiles, updateRef } from '../../src/core/refStore.ts';
import type { Ref } from '../../src/core/refStore.ts';
import { makeLinker } from '../../src/mcp/links.ts';
import { createMcpServer } from '../../src/mcp/server.ts';
import { verifyMediaSignature } from '../../src/server/auth.ts';
import type { SoundReport } from '../../src/core/sound.ts';
import { photoAnalysis, webAnalysis } from '../helpers.ts';
import { strToU8, zipSync } from 'fflate';
import { readRecipe, saveRecipe } from '../../src/core/recipes.ts';

let tmp: string;
let client: Client;

type Item = { type: string; text?: string; data?: string; mimeType?: string };
type Result = { content: Item[]; isError?: boolean };

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-mcp-'));
  process.env.DC_LIBRARY_DIR = tmp;
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMcpServer({ link: makeLinker('http://test:1', 'k', () => 0) }).connect(serverSide);
  client = new Client({ name: 'test', version: '0' });
  await client.connect(clientSide);
});
afterEach(async () => {
  await client.close();
  closeIndex();
  delete process.env.DC_LIBRARY_DIR;
  await fs.rm(tmp, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown> = {}): Promise<Result> {
  return (await client.callTool({ name, arguments: args })) as Result;
}
const textOf = (r: Result): string => r.content.filter(c => c.type === 'text').map(c => c.text).join('\n');
const imagesOf = (r: Result): Item[] => r.content.filter(c => c.type === 'image');

async function png(file: string, width = 120, height = 80): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await sharp({ create: { width, height, channels: 3, background: '#C2512E' } }).png().toFile(file);
}

async function makeRef(input: Parameters<typeof createRef>[0], patch: (ref: Ref) => void = () => {}): Promise<Ref> {
  const ref = await createRef(input);
  ref.fm.capture = { state: 'done', updated: ref.fm.added };
  patch(ref);
  await writeRef(ref);
  return ref;
}

const link = { kind: 'link', platform: 'website', url: 'https://example.com/' } as const;

async function webFixture(): Promise<Ref> {
  const ref = await makeRef({ category: 'web', title: 'Stillpage', source: link }, r => { r.fm.tags = ['editorial']; r.fm.family = 'warm-editorial-ui'; });
  const { capture } = refFiles(ref);
  await png(path.join(capture, 'desktop.png'), 2400, 1500);
  await png(path.join(capture, 'tablet.png'));
  await png(path.join(capture, 'mobile.png'), 390, 844);
  await png(path.join(capture, 'full-page.png'), 400, 3500);
  await fs.writeFile(path.join(capture, 'styles.json'), '{"fonts":["Instrument Serif"]}');
  await fs.writeFile(path.join(capture, 'page.md'), `# Stillpage\n${'x'.repeat(4000)}`);
  return ref;
}

/** A motion ref with one contact sheet and 19 sparse frames: 20 images, so 3 pages. */
async function motionFixture(): Promise<Ref> {
  const ref = await makeRef({ category: 'motion', title: 'Pause film', source: { kind: 'upload', platform: 'upload', file_name: 'pause.mp4' } });
  const { frames, source } = refFiles(ref);
  await fs.writeFile(path.join(source, 'pause.mp4'), 'not really a video');
  await png(path.join(frames, 'contact_sheet_1.jpg'), 1280, 720);
  const sparse = [];
  for (let i = 1; i <= 19; i++) {
    const name = `frame_${String(i).padStart(3, '0')}.jpg`;
    await png(path.join(frames, name));
    sparse.push({ file: `frames/${name}`, t: i });
  }
  const manifest = { duration: 20, fps: 30, width: 1920, height: 1080, sparse, sheets: [{ file: 'frames/contact_sheet_1.jpg', cells: [] }] };
  await fs.writeFile(path.join(frames, 'frames.json'), JSON.stringify(manifest));
  return ref;
}

test('lists all tools with descriptions', async () => {
  const { tools } = await client.listTools();
  expect(tools.map(t => t.name).sort()).toEqual(['get_brief', 'get_family', 'get_ref', 'get_ref_for_analysis', 'list_categories', 'list_families', 'list_pending', 'merge_families', 'reanalyse_ref', 'rename_family', 'review_families', 'save_analysis', 'save_recipe', 'search_refs', 'update_family', 'update_ref']);
  expect(tools.every(t => (t.description ?? '').length > 30)).toBe(true);
});

test('get_ref returns markdown, download links and at least one image', async () => {
  await webFixture();
  const r = await call('get_ref', { ref: 'stillpage' });
  expect(r.content[0].text).toMatch('/capture/desktop.png');
  expect(r.content[0].text).toMatch('# Stillpage');
  const images = imagesOf(r);
  expect(images.map(i => i.mimeType)).toEqual(['image/jpeg', 'image/jpeg']);
  const meta = await sharp(Buffer.from(images[0].data!, 'base64')).metadata();
  expect(meta.format).toBe('jpeg');
  expect(Math.max(meta.width!, meta.height!)).toBeLessThanOrEqual(1568);
});

test('get_ref lists download links, not paths', async () => {
  await webFixture();
  const text = textOf(await call('get_ref', { ref: 'stillpage', include_media: false }));
  expect(text).toMatch('## Files (download links, valid 7 days)');
  expect(text).toMatch('Download with curl -o <name> "<link>" when a file is needed locally.');
  expect(text).toMatch(/http:\/\/test:1\/media\/0001-stillpage\/capture\/desktop\.png\?exp=604800&sig=[0-9a-f]{64}/);
  expect(text).toMatch(/http:\/\/test:1\/media\/0001-stillpage\/ref\.md\?exp=/);
  expect(text).not.toContain(tmp);
  expect(text).not.toMatch(/Ref folder|absolute path/);
});

test('get_ref finds a ref by id or title, honours include_media, and reports a miss as a tool error', async () => {
  await webFixture();
  expect(textOf(await call('get_ref', { ref: '1' }))).toMatch('Stillpage');
  const byTitle = await call('get_ref', { ref: 'Stillpage', include_media: false });
  expect(textOf(byTitle)).toMatch('# Stillpage');
  expect(imagesOf(byTitle)).toHaveLength(0);
  const miss = await call('get_ref', { ref: 'nothing-like-this' });
  expect(miss.isError).toBe(true);
  expect(textOf(miss).split('\n')).toHaveLength(1);
});

test('mutating tools never fall back to a fuzzy title search', async () => {
  await webFixture();
  const before = await fs.readFile(path.join((await readRef(1)).dir, 'ref.md'), 'utf8');
  const save = await call('save_analysis', { ref: 'stillpage-2', analysis: webAnalysis() });
  expect(save.isError).toBe(true);
  expect(textOf(save)).toMatch('No ref matches "stillpage-2"');
  expect((await call('update_ref', { ref: '', changes: { tags: ['x'] } })).isError).toBe(true);
  expect((await call('update_ref', { ref: 'still', changes: { tags: ['x'] } })).isError).toBe(true);
  expect((await call('reanalyse_ref', { ref: '---' })).isError).toBe(true);
  expect(await fs.readFile(path.join((await readRef(1)).dir, 'ref.md'), 'utf8')).toBe(before);
});

test('read-only title search needs letters or digits in the input', async () => {
  await webFixture();
  for (const ref of ['---', '!!', '']) expect((await call('get_ref', { ref })).isError).toBe(true);
  expect((await call('get_ref_for_analysis', { ref: '---' })).isError).toBe(true);
});

test('get_ref falls back to a title search when the words are not a slug', async () => {
  await webFixture();
  const r = await call('get_ref', { ref: 'still', include_media: false });
  expect(r.isError).toBeFalsy();
  expect(textOf(r)).toMatch('# Stillpage');
});

test('get_ref for photography appends Lightroom JSON and uses source images', async () => {
  const ref = await makeRef({ category: 'photography', title: 'Winter window', source: { kind: 'upload', platform: 'upload', file_name: 'w.jpg' } },
    r => { r.fm.tool_settings = { lightroom: { Highlights2012: -40, Vibrance: 12 } }; });
  await png(path.join(refFiles(ref).source, 'w.png'));
  const r = await call('get_ref', { ref: 'winter-window' });
  expect(textOf(r)).toMatch(/"Highlights2012": -40/);
  expect(imagesOf(r)).toHaveLength(1);
});

test('get_ref for motion notes style-guide, the video path, a contact sheet and two key frames', async () => {
  await motionFixture();
  const r = await call('get_ref', { ref: 'pause-film' });
  expect(textOf(r)).toMatch(/format "style-guide"/);
  expect(textOf(r)).toMatch(/Original video: http:\/\/test:1\/media\/0001-pause-film\/source\/pause\.mp4\?exp=/);
  expect(textOf(r)).not.toContain(tmp);
  expect(imagesOf(r)).toHaveLength(3);
});

test('get_ref skips missing files silently', async () => {
  await makeRef({ category: 'web', title: 'Bare', source: link });
  const r = await call('get_ref', { ref: 'bare' });
  expect(r.isError).toBeFalsy();
  expect(imagesOf(r)).toHaveLength(0);
});

test('search_refs, list_categories and list_families', async () => {
  await webFixture();
  await proposeFamily({ name: 'Warm editorial UI', idea: 'Paper-toned editorial pages', traits: ['serif'], how_to_apply: ['Use one serif'] });
  expect(textOf(await call('search_refs', { query: 'stillpage' }))).toBe('#1 stillpage — Stillpage · web · warm-editorial-ui · editorial');
  expect(textOf(await call('search_refs', { query: 'zzzz' }))).toBe('No refs match.');
  expect(textOf(await call('list_categories'))).toMatch(/web \(Web\): 1/);
  expect(textOf(await call('list_families'))).toMatch(/warm-editorial-ui — Warm editorial UI · proposed · 1 members/);
  const family = textOf(await call('get_family', { slug: 'warm-editorial-ui' }));
  expect(family).toMatch(/Paper-toned editorial pages/);
  expect(family).toMatch(/#1 stillpage/);
  const missing = await call('get_family', { slug: 'nope' });
  expect(missing.isError).toBe(true);
});

test('list_pending separates ready refs from refs that cannot be analysed yet', async () => {
  expect(textOf(await call('list_pending'))).toBe('No refs are ready to analyse.');
  await makeRef({ category: 'web', title: 'Ready one', source: link });
  await createRef({ category: 'web', title: 'Queued one', source: link });
  await makeRef({ category: 'web', title: 'Login wall', source: link }, r => { r.fm.capture = { state: 'signin_needed', updated: r.fm.added }; });
  await makeRef({ category: 'web', title: 'Dead link', source: link }, r => { r.fm.status = 'capture_failed'; r.fm.capture = { state: 'failed', error: 'HTTP 404', updated: r.fm.added }; });
  const out = textOf(await call('list_pending'));
  const [ready, notReady] = out.split('Not ready yet:');
  expect(ready).toMatch(/1 ready to analyse:\n#1 ready-one/);
  expect(ready).not.toMatch(/queued-one/);
  expect(notReady).toMatch(/queued-one.*waiting to be captured/);
  expect(notReady).toMatch(/login-wall.*sign-in needed/);
  expect(notReady).toMatch(/dead-link.*capture failed: HTTP 404/);
});

test('get_ref_for_analysis puts the guide on page 1 only and ends with the paging line', async () => {
  await webFixture();
  await proposeFamily({ name: 'Warm editorial UI', idea: 'Paper-toned editorial pages', traits: ['serif'], how_to_apply: [] });
  const r = await call('get_ref_for_analysis', { ref: '1' });
  const t = r.content[0].text!;
  expect(t).toMatch(/Instrument Serif/);
  expect(t).toMatch('"url": "https://example.com/"');
  expect(t).toMatch('warm-editorial-ui');
  expect(t).toMatch('[truncated at 3000 characters]');
  expect(t).not.toMatch('x'.repeat(3001));
  // desktop, tablet, mobile, 3 full-page slices
  expect(imagesOf(r)).toHaveLength(6);
  expect(t.trimEnd().endsWith('Page 1 of 1.')).toBe(true);
});

test('get_ref_for_analysis pages images at 8 per page', async () => {
  await motionFixture();
  const p1 = await call('get_ref_for_analysis', { ref: 'pause-film' });
  expect(p1.content[0].text).toMatch('Page 1 of 3');
  expect(p1.content[0].text).toMatch('page: 2');
  expect(p1.content[0].text).toMatch(/contact sheet contact_sheet_1\.jpg/);
  expect(imagesOf(p1)).toHaveLength(8);
  const p2 = await call('get_ref_for_analysis', { ref: 'pause-film', page: 2 });
  expect(p2.content[0].text).toMatch('Page 2 of 3');
  expect(p2.content[0].text).not.toMatch('capture/styles.json');
  expect(p2.content[0].text).not.toMatch('Families');
  expect(imagesOf(p2)).toHaveLength(8);
  const p3 = await call('get_ref_for_analysis', { ref: 'pause-film', page: 3 });
  expect(p3.content[0].text!.trimEnd().endsWith('Page 3 of 3.')).toBe(true);
  expect(p3.content[0].text!).not.toMatch('page: 4');
  expect(imagesOf(p3)).toHaveLength(4);
  const beyond = await call('get_ref_for_analysis', { ref: 'pause-film', page: 4 });
  expect(beyond.isError).toBe(true);
});

test('get_ref_for_analysis on a ref without images is Page 1 of 1', async () => {
  await makeRef({ category: 'web', title: 'Bare', source: link });
  const r = await call('get_ref_for_analysis', { ref: 'bare' });
  expect(r.content[0].text).toMatch('Page 1 of 1');
  expect(imagesOf(r)).toHaveLength(0);
});

test('save_analysis rejects invalid input with named errors and accepts a fixed one', async () => {
  await webFixture();
  const bad = await call('save_analysis', { ref: '1', analysis: { idea: 'x' } });
  expect(bad.isError).toBe(true);
  expect(bad.content[0].text).toMatch(/sections\.layout/);
  expect(textOf(bad).split('\n').filter(l => l.startsWith('sections.')).length).toBeGreaterThan(1);

  await proposeFamily({ name: 'Warm editorial UI', idea: 'Paper-toned editorial pages', traits: ['serif'], how_to_apply: [] });
  const ok = await call('save_analysis', { ref: '1', analysis: webAnalysis() });
  expect(ok.isError).toBeFalsy();
  expect(textOf(ok)).toMatch(/^Saved #1 → family warm-editorial-ui\n/);
  expect(textOf(ok)).toMatch('review_families');
  expect((await readRef(1)).fm.status).toBe('analysed');
});

test('save_analysis reports a newly proposed family', async () => {
  await webFixture();
  const family = { new: true as const, name: 'Fresh look', idea: 'A new look', traits: ['a'], how_to_apply: ['b'] };
  const ok = await call('save_analysis', { ref: 'stillpage', analysis: webAnalysis({ family }) });
  expect(textOf(ok)).toMatch(/^Saved #1 → family fresh-look \(new, proposed\)/);
});

test('save_analysis with a locked family that has no family file still succeeds', async () => {
  const ref = await webFixture();
  ref.fm.family = 'ghost-family';
  ref.fm.locked_fields = ['family'];
  await writeRef(ref);
  const ok = await call('save_analysis', { ref: '1', analysis: webAnalysis() });
  expect(ok.isError).toBeFalsy();
  expect(textOf(ok)).toMatch('Saved #1 → family ghost-family (locked; no family file)');
});

test('update_ref edits and locks fields, and reports validation errors line by line', async () => {
  await webFixture();
  await proposeFamily({ name: 'Warm editorial UI', idea: 'x', traits: [], how_to_apply: [] });
  await call('save_analysis', { ref: '1', analysis: webAnalysis() });
  const ok = await call('update_ref', { ref: '1', changes: { palette: [{ hex: '#D16D59', role: 'accent', confidence: 'measured' }] } });
  expect(ok.isError).toBeFalsy();
  const fm = (await readRef(1)).fm;
  expect(fm.palette[0].hex).toBe('#D16D59');
  expect(fm.locked_fields).toContain('palette');

  const bad = await call('update_ref', { ref: '1', changes: { category: 'app', palette: [{ hex: '#d16d59', role: 'accent', confidence: 'measured' }] } });
  expect(bad.isError).toBe(true);
  expect(textOf(bad).split('\n').length).toBeGreaterThan(2);
  expect(textOf(bad)).toMatch(/category/);
});

test('reanalyse_ref sets a ref back to pending', async () => {
  await webFixture();
  await proposeFamily({ name: 'Warm editorial UI', idea: 'x', traits: [], how_to_apply: [] });
  await call('save_analysis', { ref: '1', analysis: webAnalysis() });
  expect((await call('reanalyse_ref', { ref: '1' })).isError).toBeFalsy();
  expect((await readRef(1)).fm.status).toBe('pending');
  expect((await call('reanalyse_ref', { ref: '99' })).isError).toBe(true);
});

test('update_family and review_families', async () => {
  await proposeFamily({ name: 'Solo', idea: 'One only', traits: ['t1'], how_to_apply: [] });
  await proposeFamily({ name: 'Other', idea: 'Another', traits: ['t2'], how_to_apply: [] });
  const updated = await call('update_family', { slug: 'solo', idea: 'Still one', traits: ['t1', 't3'] });
  expect(textOf(updated)).toMatch(/Still one/);
  expect(textOf(updated)).toMatch(/- t3/);
  expect((await call('update_family', { slug: 'solo' })).isError).toBe(true);
  expect((await call('update_family', { slug: 'ghost', idea: 'x' })).isError).toBe(true);
  const review = textOf(await call('review_families'));
  expect(review).toMatch(/solo — Solo · proposed · 0 members/);
  expect(review).toMatch('do not merge without confirmation');
});

test('merge_families refuses without confirmed_by_user', async () => {
  await proposeFamily({ name: 'A fam', idea: 'a', traits: [], how_to_apply: [] });
  await proposeFamily({ name: 'B fam', idea: 'b', traits: [], how_to_apply: [] });
  const missing = await call('merge_families', { from: 'a-fam', into: 'b-fam' });
  expect(missing.isError).toBe(true);
  const no = await call('merge_families', { from: 'a-fam', into: 'b-fam', confirmed_by_user: false });
  expect(no.isError).toBe(true);
  expect(textOf(await call('list_families'))).toMatch('a-fam');
});

test('merge_families and rename_family work when confirmed', async () => {
  await webFixture();
  await proposeFamily({ name: 'A fam', idea: 'a', traits: [], how_to_apply: [] });
  await proposeFamily({ name: 'B fam', idea: 'b', traits: [], how_to_apply: [] });
  const ref = await readRef(1);
  await writeRef({ fm: { ...ref.fm, family: 'a-fam' }, dir: ref.dir });

  const renameNo = await call('rename_family', { slug: 'b-fam', new_name: 'Bee' });
  expect(renameNo.isError).toBe(true);
  const renamed = await call('rename_family', { slug: 'b-fam', new_name: 'Bee', confirmed_by_user: true });
  expect(textOf(renamed)).toMatch('bee');

  const merged = await call('merge_families', { from: 'a-fam', into: 'bee', confirmed_by_user: true });
  expect(merged.isError).toBeFalsy();
  expect((await readRef(1)).fm.family).toBe('bee');
  expect((await call('merge_families', { from: 'a-fam', into: 'bee', confirmed_by_user: true })).isError).toBe(true);
});

test('get_brief renders refs and reports style-guide misuse as a tool error', async () => {
  await webFixture();
  expect(textOf(await call('get_brief', { refs: ['1'] }))).toMatch(/Stillpage/);
  const bad = await call('get_brief', { refs: ['stillpage'], format: 'style-guide' });
  expect(bad.isError).toBe(true);
  expect((await call('get_brief', { refs: ['404'] })).isError).toBe(true);
});

test('get_brief style-guide adds a dated video link', async () => {
  await motionFixture();
  const r = textOf(await call('get_brief', { refs: ['pause-film'], format: 'style-guide' }));
  expect(r).toMatch(/Original video for #\d+ \(valid until 1970-01-08\): http:\/\/test:1\/media\/.*pause\.mp4\?exp=/);
  expect(r).toMatch(/\*\*Original video:\*\* ref #\d+/);
  expect(r).not.toContain(tmp);
});

test('get_brief plain brief carries no links', async () => {
  await webFixture();
  expect(textOf(await call('get_brief', { refs: ['1'] }))).not.toMatch('/media/');
});

test('get_ref_for_analysis prints no server paths', async () => {
  await webFixture();
  const r = textOf(await call('get_ref_for_analysis', { ref: 'stillpage' }));
  expect(r).not.toContain(tmp);
});

test('list_pending scrubs library paths from capture errors', async () => {
  await makeRef({ category: 'web', title: 'Broken', source: link }, r => {
    r.fm.capture = { state: 'failed', updated: r.fm.added, error: `ENOENT: no such file ${tmp}/refs/0001-broken/capture/x.png` };
  });
  const out = textOf(await call('list_pending'));
  expect(out).toMatch('capture failed');
  expect(out).not.toContain(tmp);
  expect(out).toContain('<library>/refs/0001-broken/capture/x.png');
});

test('link for a file with non-ASCII characters is encoded and verifies', async () => {
  const ref = await makeRef({ category: 'motion', title: 'Cafe film', source: { kind: 'upload', platform: 'upload', file_name: 'café.mov' } });
  await fs.writeFile(path.join(refFiles(ref).source, 'café.mov'), 'x');
  const text = textOf(await call('get_ref', { ref: 'cafe-film', include_media: false }));
  const m = /(http:\/\/test:1\/media\/\S*caf%C3%A9\.mov)\?exp=(\d+)&sig=([0-9a-f]{64})/.exec(text);
  expect(m).not.toBeNull();
  const rel = decodeURIComponent(new URL(m![1]).pathname.slice('/media/'.length));
  expect(rel).toBe(`${path.basename(ref.dir)}/source/café.mov`);
  expect(verifyMediaSignature(rel, m![2], m![3], 'k', 0)).toBe('ok');
});

test('link for a file with spaces verifies', async () => {
  const ref = await makeRef({ category: 'motion', title: 'Clip film', source: { kind: 'upload', platform: 'upload', file_name: 'my clip.mov' } });
  await fs.writeFile(path.join(refFiles(ref).source, 'my clip.mov'), 'x');
  const text = textOf(await call('get_ref', { ref: 'clip-film', include_media: false }));
  const m = /(http:\/\/test:1\/media\/\S*my%20clip\.mov)\?exp=(\d+)&sig=([0-9a-f]{64})/.exec(text);
  expect(m).not.toBeNull();
  const rel = decodeURIComponent(new URL(m![1]).pathname.slice('/media/'.length));
  expect(rel).toBe(`${path.basename(ref.dir)}/source/my clip.mov`);
  expect(verifyMediaSignature(rel, m![2], m![3], 'k', 0)).toBe('ok');
});

test('photography analysis round-trips through save_analysis', async () => {
  await makeRef({ category: 'photography', title: 'Winter window', source: link });
  await proposeFamily({ name: 'Warm film light', idea: 'x', traits: [], how_to_apply: [] });
  const ok = await call('save_analysis', { ref: 'winter-window', analysis: photoAnalysis() });
  expect(ok.isError).toBeFalsy();
  expect(textOf(await call('get_ref', { ref: 'winter-window', include_media: false }))).toMatch(/GrainAmount/);
});

test('prompt analyse-new-refs exists and names the steps', async () => {
  const { prompts } = await client.listPrompts();
  expect(prompts.map(p => p.name)).toContain('analyse-new-refs');
  const got = await client.getPrompt({ name: 'analyse-new-refs' });
  const body = (got.messages[0].content as { text: string }).text;
  for (const tool of ['list_pending', 'get_ref_for_analysis', 'save_analysis', 'update_family', 'review_families']) expect(body).toMatch(tool);
});

test('beforeTool runs before every tool call, and its failure never fails the tool', async () => {
  let calls = 0;
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMcpServer({
    link: makeLinker('http://test:1', 'k', () => 0),
    beforeTool: async () => {
      calls += 1;
      throw new Error('could not start the library server');
    },
  }).connect(serverSide);
  const local = new Client({ name: 'local', version: '0' });
  await local.connect(clientSide);
  const result = (await local.callTool({ name: 'list_categories', arguments: {} })) as Result;
  expect(result.isError).toBeFalsy();
  expect(calls).toBe(1);
  await local.close();
});

test('a ref with several items: analysis covers every item, labelled, and waits until they are all captured', async () => {
  const ref = await webFixture();
  const { item } = await addRefItem(ref.fm.id, { source: { kind: 'link', platform: 'website', url: 'https://example.com/pricing' }, note: 'tiers' });
  const dir = path.join(ref.dir, 'items', String(item.n));
  await png(path.join(dir, 'capture', 'desktop.png'));
  await fs.writeFile(path.join(dir, 'capture', 'page.md'), '# Pricing\nThree tiers');

  // Item 2 is still queued, so the ref isn't ready.
  expect(textOf(await call('list_pending'))).toMatch(/Not ready yet:\n#1 .* queued: waiting to be captured/);
  await updateRef(ref.fm.id, r => { r.fm.items![0]!.capture = { state: 'done', updated: r.fm.added }; });
  expect(textOf(await call('list_pending'))).toMatch(/1 ready to analyse:\n#1 stillpage .* · 2 items/);

  const p1 = textOf(await call('get_ref_for_analysis', { ref: '1' }));
  expect(p1).toContain('## This ref holds 2 items');
  expect(p1).toContain('- item 2: https://example.com/pricing · note: tiers');
  expect(p1).toContain('## item 2 capture/page.md\n\n# Pricing\nThree tiers');
  expect(p1).toContain('1. item 1 · capture/desktop.png');
  expect(p1).toContain('7. item 2 · capture/desktop.png');

  const got = textOf(await call('get_ref', { ref: '1', include_media: false }));
  expect(got).toContain('### Item 2: https://example.com/pricing');
  expect(got).toContain('Item 2 capture files:');
  expect(got).toContain('## More in this ref (2 items, files in items/<n>/)');
});

test('a further item that failed does not hold the ref back from analysis', async () => {
  const ref = await webFixture();
  await addRefItem(ref.fm.id, { source: { kind: 'link', platform: 'website', url: 'https://example.com/gone' } });
  await updateRef(ref.fm.id, r => { r.fm.items![0]!.capture = { state: 'failed', error: 'gone', updated: r.fm.added }; });
  expect(textOf(await call('list_pending'))).toMatch(/^1 ready to analyse:/);
});

const RECIPE_META = { made_with: ['remotion'], key: 'shotcraft/exploded-view', credit: 'Video Shotcraft', licence: 'Apache-2.0' };
const zipOfFiles = (count: number) =>
  zipSync(Object.fromEntries(Array.from({ length: count }, (_, i) => [`src/File${String(i).padStart(3, '0')}.tsx`, strToU8('x'.repeat(i + 1))])));

test('get_ref returns the whole recipe after the breakdown, with code names, sizes and one zip link', async () => {
  const ref = await motionFixture();
  const guide = `# Exploded view\n\n${'Parts fly apart. '.repeat(100)}\n\nTHE END OF THE GUIDE`;
  await saveRecipe(ref.fm.id, { guide, meta: RECIPE_META, codeZip: zipOfFiles(3) });
  const out = textOf(await call('get_ref', { ref: String(ref.fm.id), include_media: false }));
  const recipeAt = out.indexOf('## Recipe');
  expect(recipeAt).toBeGreaterThan(out.indexOf('# Pause film'));
  expect(out.indexOf('## Recipe', recipeAt + 1)).toBe(-1);
  expect(out).toContain(guide);
  expect(out).toContain('Made with: remotion');
  expect(out).toContain('src/File000.tsx (1 B)');
  expect(out).toContain('src/File002.tsx (3 B)');
  const zipLinks = out.match(/http:\/\/test:1\/media\/[^\s]*code\.zip[^\s]*/g) ?? [];
  expect(zipLinks).toHaveLength(1);
  expect(out).not.toMatch(/frame_0\d\d\.jpg/);
});

test('get_ref lists at most 60 code files, and stays short for the longest guide', async () => {
  const ref = await motionFixture();
  await saveRecipe(ref.fm.id, { guide: 'g'.repeat(45_000), meta: RECIPE_META, codeZip: zipOfFiles(75) });
  const out = textOf(await call('get_ref', { ref: String(ref.fm.id), include_media: false }));
  expect(out).toContain('src/File059.tsx');
  expect(out).not.toContain('src/File060.tsx');
  expect(out).toContain('…and 15 more in the zip');
  expect(out.length).toBeLessThan(70_000);
});

test('search_refs marks and filters refs with recipes', async () => {
  const ref = await motionFixture();
  await webFixture();
  await saveRecipe(ref.fm.id, { guide: 'guide', meta: RECIPE_META });
  const all = textOf(await call('search_refs', {}));
  expect(all).toMatch(new RegExp(`#${ref.fm.id} .* · recipe$`, 'm'));
  expect(all.split('\n').filter(line => line.endsWith(' · recipe'))).toHaveLength(1);
  const only = textOf(await call('search_refs', { recipe: true }));
  expect(only.split('\n')).toHaveLength(1);
  expect(only).toContain(`#${ref.fm.id} `);
});

test('save_recipe stores a guide, keeps existing code and key, and names the limit when too long', async () => {
  const ref = await motionFixture();
  await saveRecipe(ref.fm.id, { guide: 'old', meta: RECIPE_META, codeZip: zipOfFiles(2) });
  const ok = await call('save_recipe', { ref: String(ref.fm.id), guide: 'new guide', made_with: ['hyperframes'], credit: 'Me' });
  expect(ok.isError).toBeFalsy();
  const recipe = await readRecipe(await readRef(ref.fm.id));
  expect(recipe?.guide).toBe('new guide');
  expect(recipe?.files).toHaveLength(2);
  expect((await readRef(ref.fm.id)).fm.recipe).toMatchObject({ made_with: ['hyperframes'], credit: 'Me', key: 'shotcraft/exploded-view' });

  const long = await call('save_recipe', { ref: String(ref.fm.id), guide: 'x'.repeat(45_001), made_with: ['remotion'] });
  expect(long.isError).toBe(true);
  expect(textOf(long)).toContain('45000');
  expect((await readRecipe(await readRef(ref.fm.id)))?.guide).toBe('new guide');
});

test('save_recipe keeps credit, licence and upstream when they are not passed', async () => {
  const ref = await motionFixture();
  await saveRecipe(ref.fm.id, { guide: 'old', meta: { ...RECIPE_META, upstream: 'https://example.com/x' } });
  const ok = await call('save_recipe', { ref: String(ref.fm.id), guide: 'fixed typo', made_with: ['remotion'] });
  expect(ok.isError).toBeFalsy();
  expect((await readRef(ref.fm.id)).fm.recipe).toMatchObject({
    credit: 'Video Shotcraft', licence: 'Apache-2.0', upstream: 'https://example.com/x', key: 'shotcraft/exploded-view',
  });
});

test('a video is analysed with its shots, sound and transcript, and save_analysis names what is missing', async () => {
  const ref = await makeRef({ category: 'videography', title: 'Build log', source: { kind: 'link', platform: 'youtube', url: 'https://youtu.be/x' } });
  const { frames } = refFiles(ref);
  await png(path.join(frames, 'contact_sheet_1.jpg'));
  await png(path.join(frames, 'overview_sheet_1.jpg'));
  await fs.writeFile(path.join(frames, 'frames.json'), JSON.stringify({
    duration: 200, fps: 25, width: 1920, height: 1080, sparse: [], cuts: [50, 120],
    sheets: [{ file: 'frames/contact_sheet_1.jpg', cells: [0, 0.5] }], overview: [{ file: 'frames/overview_sheet_1.jpg', cells: [25, 85, 160] }],
  }));
  await png(path.join(ref.dir, 'sound', 'map.jpg'));
  const report: SoundReport = {
    version: 1, measured: ref.fm.added, duration: 200, audible: true, listening: 'done',
    loudness: { integrated_lufs: -15.6, range_lu: 8.4, true_peak_db: 0.3 },
    speech: { language: 'en', words: 2, share: 0.1, wpm: 200, level_db: -20, gap_db: -30, lines: [{ start: 3, end: 4, text: 'Hello workshop' }] },
  };
  await fs.writeFile(path.join(ref.dir, 'sound', 'sound.json'), JSON.stringify(report));

  const first = textOf(await call('get_ref_for_analysis', { ref: String(ref.fm.id) }));
  expect(first).toContain('## The recipe: script to export');
  expect(first).toContain('"has_recipe": false');
  expect(first).toContain('3 shots: average 66.67s');
  expect(first).toContain('-15.6 LUFS');
  expect(first).toContain('contact sheet contact_sheet_1.jpg (4 across, read left to right: 0s, 0.5s)');
  expect(first).toContain('whole-runtime sheet overview_sheet_1.jpg (4 across, read left to right: 25s, 85s, 160s)');
  expect(first).toContain('sound/map.jpg');
  // The words get a page of their own, even when the images fit on the first.
  expect(first).not.toContain('Hello workshop');
  expect(first).toContain('Page 1 of 2');
  expect(textOf(await call('get_ref_for_analysis', { ref: String(ref.fm.id), page: 2 }))).toContain('0:03.0 Hello workshop');

  const one = ['x'];
  const analysis = {
    ...webAnalysis(), family: { new: true, name: 'Build logs', idea: 'i', traits: one, how_to_apply: one },
    sections: { cut_map: one, camera_movement: one, framing: one, light: one, colour_grade: one, transitions: one, pace: one },
  };
  const bare = textOf(await call('save_analysis', { ref: String(ref.fm.id), analysis }));
  expect(bare).toMatch(/no `sound` section/);
  expect(bare).toMatch(/save_recipe/);
  await call('save_recipe', { ref: String(ref.fm.id), guide: '# How', made_with: ['davinci resolve'] });
  const full = textOf(await call('save_analysis', {
    ref: String(ref.fm.id), analysis: { ...analysis, family: { slug: 'build-logs' }, sections: { ...analysis.sections, sound: ['-15.6 LUFS'] } },
  }));
  expect(full).not.toContain('Missing:');
  expect(textOf(await call('get_ref', { ref: String(ref.fm.id), include_media: false }))).toMatch(/sound\/sound\.json/);
});

test('a video whose sound cannot be measured is still analysed, and says so', async () => {
  const ref = await motionFixture();
  const text = textOf(await call('get_ref_for_analysis', { ref: String(ref.fm.id) }));
  expect(text).toMatch(/sound couldn't be measured/i);
  expect(text).not.toContain(tmp);
  expect(text).not.toContain('## The recipe: script to export');
  expect(text).toContain('Page 1 of');
});
