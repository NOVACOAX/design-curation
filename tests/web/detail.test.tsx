import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { Analysis, RefFrontMatter } from '../../src/core/schema.ts';
import type { FamilyWithMembers } from '../../src/core/families.ts';
import type { RefDetail } from '../../web/src/api.ts';
import { navigation } from '../../web/src/api.ts';
import { FamilyPage } from '../../web/src/pages/FamilyPage.tsx';
import { QueuePage } from '../../web/src/pages/QueuePage.tsx';
import { RefDetailPage, sourceLink } from '../../web/src/pages/RefDetailPage.tsx';
import { SearchPage } from '../../web/src/pages/SearchPage.tsx';
import { minimalRef, motionRef, photoAnalysis } from '../helpers.ts';

type Handler = (init: RequestInit | undefined, url: URL) => unknown;

/** Replaces `fetch`. Keys are a pathname, optionally prefixed with a method ("POST /api/refs/2/retry"). */
function mockFetch(routes: Record<string, Handler>) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:4637');
    const method = (init?.method ?? 'GET').toUpperCase();
    const handler = routes[`${method} ${url.pathname}`] ?? (method === 'GET' ? routes[url.pathname] : undefined);
    if (!handler) return json({ error: `No mock for ${method} ${url.pathname}` }, 404);
    const result = handler(init, url);
    return result instanceof Response ? result : json(result);
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const calls = (fn: ReturnType<typeof mockFetch>, method: string, path: string) =>
  fn.mock.calls.filter(([input, init]) =>
    (init?.method ?? 'GET').toUpperCase() === method && new URL(String(input), 'http://x').pathname === path);

/** An analysed ref's front matter, built from an analysis fixture. */
function analysed(analysis: Analysis, overrides: Partial<RefFrontMatter> = {}): RefFrontMatter {
  const { family, title: _title, ...rest } = analysis;
  return minimalRef({
    ...rest,
    status: 'analysed',
    analysed: '2026-11-13T10:00:00.000Z',
    capture: { state: 'done', updated: '2026-11-13T09:05:00.000Z' },
    family: 'slug' in family ? family.slug : undefined,
    ...overrides,
  });
}

const detail = (fm: RefFrontMatter, files: Partial<RefDetail['files']> = {}, items: RefDetail['items'] = []): RefDetail => ({
  fm,
  files: { base: '', capture: [], frames: null, source: [], ...files },
  items,
  body: '',
});

const families: FamilyWithMembers[] = [
  {
    slug: 'warm-film-light', name: 'Warm Film Light', idea: 'Low sun, warm grade', traits: ['Side light'],
    how_to_apply: ['Warm neutrals'], status: 'accepted', created: '2026-11-13T09:00:00.000Z', members: [2, 9],
  },
  {
    slug: 'print-tech-paper', name: 'Print-Tech Paper', idea: 'Paper and halftone', traits: [],
    how_to_apply: [], status: 'proposed', created: '2026-11-13T09:00:00.000Z', members: [1],
  },
];

function renderDetail(id: number) {
  return render(
    <MemoryRouter initialEntries={[`/ref/${id}`]}>
      <Routes>
        <Route path="/ref/:id" element={<RefDetailPage families={families} />} />
        <Route path="/photography" element={<p>Photography library</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

const photo = analysed(photoAnalysis(), {
  id: 2,
  slug: 'winter-window',
  title: 'Winter Window',
  category: 'photography',
  source: { kind: 'upload', platform: 'upload', file_name: 'window.jpg' },
});

let writeText: ReturnType<typeof vi.fn>;

let play: ReturnType<typeof vi.fn>;
beforeEach(() => {
  // jsdom can't play media; this stands in for a browser that allows playing with sound.
  play = vi.fn(async () => undefined);
  Object.defineProperty(HTMLMediaElement.prototype, 'play', { value: play, configurable: true, writable: true });
  writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});

afterEach(() => {
  cleanup();
  delete (window as { isSecureContext?: boolean }).isSecureContext;
  delete (document as { execCommand?: unknown }).execCommand;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('photo ref shows Lightroom table and estimate marks', async () => {
  mockFetch({ '/api/refs/2': () => detail(photo, { source: ['/media/0002-winter-window/source/window.jpg'] }) });
  renderDetail(2);

  expect(await screen.findByRole('heading', { level: 1, name: 'Winter Window' })).toBeInTheDocument();
  const row = screen.getByRole('row', { name: /Highlights2012/ });
  expect(within(row).getByText('-40')).toBeInTheDocument();
  // Lightroom rows follow the develop panel's order, not the analysis's.
  const keys = screen.getAllByRole('rowheader').map(cell => cell.textContent);
  expect(keys).toEqual(['Highlights2012', 'Shadows2012', 'Vibrance', 'GrainAmount']);

  const marks = screen.getAllByText('est.');
  expect(marks.length).toBeGreaterThanOrEqual(3); // two palette entries and the Lightroom block
  expect(marks[0]).toHaveAttribute('title', 'Estimated from the image');
  expect(screen.getByRole('heading', { name: /Lightroom starting point/ })).toHaveTextContent('est.');

  // Palette and the family link, then the photography sections and the direction panel.
  expect(screen.getByText('#D9A66C')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /Warm Film Light — 2 refs/ })).toHaveAttribute('href', '/family/warm-film-light');
  expect(screen.getByRole('heading', { name: 'Colour grade' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Photoshop notes' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Direction for web / app' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Carry over' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Style guide' })).not.toBeInTheDocument();
});

test('motion ref offers style guide copy', async () => {
  const fm = motionRef().fm;
  const fetchMock = mockFetch({
    '/api/refs/7': () => detail(fm),
    '/api/refs/7/brief': (_init, url) => ({ markdown: `# ${url.searchParams.get('format')}` }),
  });
  renderDetail(7);

  expect(await screen.findByRole('button', { name: 'Copy brief' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Style guide' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('# style-guide'));
  expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
  expect(calls(fetchMock, 'GET', '/api/refs/7/brief')).toHaveLength(1);

  fireEvent.click(screen.getByRole('button', { name: 'Copy brief' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('# brief'));
});

test('SignInAction links to the helper scheme', async () => {
  const fm = minimalRef({
    id: 7,
    title: 'Dusk Rooftop',
    category: 'photography',
    source: { kind: 'link', platform: 'instagram', url: 'https://www.instagram.com/p/abc/' },
    capture: { state: 'signin_needed', updated: '2026-11-13T09:05:00.000Z' },
  });
  mockFetch({ '/api/refs/7': () => detail(fm) });
  renderDetail(7);

  const link = await screen.findByRole('link', { name: 'Sign in' });
  expect(link).toHaveAttribute('href', 'design-curation-signin://ref/7');
  expect(screen.getByText(/Opens the site in a sign-in window \(the Design Curation Sign-In helper\)/)).toBeInTheDocument();
  expect(screen.getByText(/from Instagram/)).toBeInTheDocument();
});

/** Plain http on the LAN: no clipboard API, only the old copy command. */
function insecureContext(copyWorks: boolean) {
  Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
  const execCommand = vi.fn((command: string) => command === 'copy' && copyWorks);
  Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true });
  return execCommand;
}

test('Copy brief falls back when not a secure context', async () => {
  const fm = motionRef().fm;
  mockFetch({ '/api/refs/7': () => detail(fm), '/api/refs/7/brief': () => ({ markdown: '# brief' }) });
  const execCommand = insecureContext(true);
  renderDetail(7);

  fireEvent.click(await screen.findByRole('button', { name: 'Copy brief' }));
  expect(await screen.findByText('Brief copied')).toBeInTheDocument();
  expect(execCommand).toHaveBeenCalledWith('copy');
  expect(writeText).not.toHaveBeenCalled();
  expect(document.querySelector('textarea')).toBeNull(); // the hidden helper is cleaned up
});

test('Copy brief shows the text when copying fails', async () => {
  const fm = motionRef().fm;
  mockFetch({ '/api/refs/7': () => detail(fm), '/api/refs/7/brief': () => ({ markdown: '# brief\n\nWarm light.' }) });
  insecureContext(false);
  renderDetail(7);

  fireEvent.click(await screen.findByRole('button', { name: 'Copy brief' }));
  const dialog = await screen.findByRole('dialog', { name: 'Copy the brief' });
  const box = within(dialog).getByRole('textbox') as HTMLTextAreaElement;
  expect(box.value).toBe('# brief\n\nWarm light.');
  await waitFor(() => expect([box.selectionStart, box.selectionEnd]).toEqual([0, box.value.length]));
  expect(screen.queryByText('Brief copied')).not.toBeInTheDocument();

  fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('a 401 sends the browser to /login', async () => {
  const toLogin = vi.spyOn(navigation, 'toLogin').mockImplementation(() => undefined);
  mockFetch({ '/api/refs/2': () => json({ error: 'Sign in first' }, 401) });
  renderDetail(2);
  await waitFor(() => expect(toLogin).toHaveBeenCalledTimes(1));
});

test('pending ref tells you to say analyse new refs', async () => {
  const fm = minimalRef({ id: 3, capture: { state: 'done', updated: '2026-11-13T09:05:00.000Z' } });
  mockFetch({ '/api/refs/3': () => detail(fm) });
  renderDetail(3);

  const message = await screen.findByText(/Awaiting analysis — in Claude Code, say/);
  expect(within(message).getByText('analyse new refs')).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Direction for web / app' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Re-analyse' })).not.toBeInTheDocument();
});

test('editing tags PATCHes the ref', async () => {
  let current = photo;
  const fetchMock = mockFetch({
    '/api/refs/2': () => detail(current),
    'PATCH /api/refs/2': init => {
      current = { ...current, ...JSON.parse(String(init?.body)) as Partial<RefFrontMatter> };
      return { fm: current };
    },
  });
  renderDetail(2);

  const input = await screen.findByRole('textbox', { name: 'Add a tag' });
  fireEvent.change(input, { target: { value: 'grain' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(calls(fetchMock, 'PATCH', '/api/refs/2')).toHaveLength(1));
  const [, init] = calls(fetchMock, 'PATCH', '/api/refs/2')[0]!;
  expect(JSON.parse(String(init?.body))).toEqual({ tags: ['film', 'warm', 'window-light', 'grain'] });
  expect(await screen.findByRole('button', { name: 'Remove tag grain' })).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Remove tag warm' }));
  await waitFor(() => expect(calls(fetchMock, 'PATCH', '/api/refs/2')).toHaveLength(2));
  expect(JSON.parse(String(calls(fetchMock, 'PATCH', '/api/refs/2')[1]![1]?.body))).toEqual({ tags: ['film', 'window-light', 'grain'] });
});

test('the edit form PATCHes only the fields that changed', async () => {
  let current = photo;
  const fetchMock = mockFetch({
    '/api/refs/2': () => detail(current),
    'PATCH /api/refs/2': init => {
      const patch = JSON.parse(String(init?.body)) as Partial<RefFrontMatter> & { family?: string | null };
      current = { ...current, ...patch, family: patch.family === null ? undefined : patch.family ?? current.family };
      return { fm: current };
    },
  });
  renderDetail(2);

  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  const form = screen.getByRole('form', { name: 'Edit ref' });
  fireEvent.change(within(form).getByLabelText('Title'), { target: { value: 'Winter Window, Oslo' } });
  fireEvent.change(within(form).getByLabelText('Family'), { target: { value: '' } });
  fireEvent.change(within(form).getByLabelText('Your notes'), { target: { value: 'The grain is the point' } });
  fireEvent.click(within(form).getByRole('button', { name: 'Save changes' }));

  await waitFor(() => expect(calls(fetchMock, 'PATCH', '/api/refs/2')).toHaveLength(1));
  expect(JSON.parse(String(calls(fetchMock, 'PATCH', '/api/refs/2')[0]![1]?.body))).toEqual({
    title: 'Winter Window, Oslo',
    family: null,
    user_notes: 'The grain is the point',
  });
  expect(await screen.findByRole('heading', { level: 1, name: 'Winter Window, Oslo' })).toBeInTheDocument();
  expect(screen.getByText('◇ Unsorted')).toBeInTheDocument();
  expect(screen.getByText('The grain is the point')).toBeInTheDocument();
});

test('delete asks "Move to trash?" and goes back to the library', async () => {
  const fetchMock = mockFetch({
    '/api/refs/2': () => detail(photo),
    'DELETE /api/refs/2': () => ({ ok: true }),
  });
  renderDetail(2);

  fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
  const dialog = screen.getByRole('alertdialog', { name: 'Move to trash?' });
  expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(calls(fetchMock, 'DELETE', '/api/refs/2')).toHaveLength(0);

  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  fireEvent.click(screen.getByRole('button', { name: 'Move to trash' }));
  expect(await screen.findByText('Photography library')).toBeInTheDocument();
  expect(calls(fetchMock, 'DELETE', '/api/refs/2')).toHaveLength(1);
});

test('clicking a sparse frame seeks the video', async () => {
  const fm = motionRef().fm;
  mockFetch({
    '/api/refs/7': () => detail(fm, {
      source: ['/media/0007-pause-film/source/pause.mp4'],
      frames: {
        duration: 33, fps: 30, width: 1920, height: 1080, sheets: [],
        sparse: [{ file: 'frames/sparse_001.jpg', t: 0 }, { file: 'frames/sparse_002.jpg', t: 4.5 }],
      },
    }),
  });
  const { container } = renderDetail(7);

  const jump = await screen.findByRole('button', { name: 'Jump to 0:04.5' });
  expect(jump.querySelector('img')).toHaveAttribute('src', '/media/0007-pause-film/frames/sparse_002.jpg');
  const video = container.querySelector('video')!;
  expect(video).toHaveAttribute('controls');
  expect(video).toHaveAttribute('preload', 'metadata');
  fireEvent.click(jump);
  expect(video.currentTime).toBe(4.5);
});

test('a video ref plays as it opens, and muted when the browser won\'t play its sound', async () => {
  play.mockRejectedValueOnce(new DOMException('needs a gesture', 'NotAllowedError'));
  mockFetch({ '/api/refs/7': () => detail(motionRef().fm, { source: ['/media/0007-pause-film/source/pause.mp4'] }) });
  const { container } = renderDetail(7);
  await waitFor(() => expect(play).toHaveBeenCalledTimes(2));
  expect((container.querySelector('video') as HTMLVideoElement).muted).toBe(true);
});

test('a video ref waits to be played for someone who asked for reduced motion', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce'), media: query, addEventListener() {}, removeEventListener() {} }));
  mockFetch({ '/api/refs/7': () => detail(motionRef().fm, { source: ['/media/0007-pause-film/source/pause.mp4'] }) });
  const { container } = renderDetail(7);
  await waitFor(() => expect(container.querySelector('video')).not.toBeNull());
  expect(play).not.toHaveBeenCalled();
});

test('web ref switches between captures', async () => {
  const fm = analysed(photoAnalysis(), { id: 1, category: 'web', tool_settings: undefined });
  const media = (name: string) => `/media/0001-stillpage/capture/${name}`;
  const { container } = (() => {
    mockFetch({ '/api/refs/1': () => detail(fm, { capture: ['desktop.png', 'full-page.png', 'mobile.png', 'scroll.mp4', 'styles.json'].map(media) }) });
    return renderDetail(1);
  })();

  // It opens on the scroll video, playing, as the card did under the pointer.
  const scroll = await screen.findByRole('button', { name: 'Scroll video' });
  expect(scroll).toHaveAttribute('aria-pressed', 'true');
  expect(container.querySelector('video')).toHaveAttribute('src', media('scroll.mp4'));
  expect(play).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Tablet' })).not.toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: /^(Desktop|Mobile|Full page|Scroll video)$/ }).map(b => b.textContent))
    .toEqual(['Desktop', 'Mobile', 'Full page', 'Scroll video']);
  fireEvent.click(screen.getByRole('button', { name: 'Desktop' }));
  expect(container.querySelector('video')).toBeNull();
  expect(container.querySelector('.media__stage img')).toHaveAttribute('src', media('desktop.png'));
  expect(screen.getByText(/Web · example\.com/)).toBeInTheDocument();
});

test('capture_failed ref shows the error and attaches a dropped file', async () => {
  const fm = minimalRef({
    id: 4,
    status: 'capture_failed',
    capture: { state: 'failed', error: 'The post was deleted', updated: '2026-11-13T09:05:00.000Z' },
  });
  const fetchMock = mockFetch({
    '/api/refs/4': () => detail(fm),
    'POST /api/refs/4/attach': () => ({ ok: true }),
  });
  renderDetail(4);

  expect(await screen.findByText('The post was deleted')).toBeInTheDocument();
  const zone = screen.getByText('Drop a screenshot or the file here').closest('.drop-zone')!;
  const file = new File(['x'], 'shot.png', { type: 'image/png' });
  fireEvent.drop(zone, { dataTransfer: { files: [file], types: ['Files'] } });
  expect(await screen.findByText('Attached. Capturing it now.')).toBeInTheDocument();
  const [, init] = calls(fetchMock, 'POST', '/api/refs/4/attach')[0]!;
  expect((init?.body as FormData).get('file')).toBeInstanceOf(File);
});

test('queue groups refs by what they wait on', async () => {
  const card = (id: number, title: string, status: string, capture_state: string) => ({
    id, slug: title.toLowerCase(), title, category: 'web', tags: [], status, capture_state, added: '2026-11-13T09:00:00.000Z', hexes: [],
  });
  const fetchMock = mockFetch({
    '/api/refs': () => [
      card(1, 'Awaiting', 'pending', 'done'),
      card(2, 'Busy', 'pending', 'capturing'),
      card(3, 'Walled', 'pending', 'signin_needed'),
      card(4, 'Broken', 'capture_failed', 'failed'),
    ],
    '/api/refs/4': () => detail(minimalRef({ id: 4, status: 'capture_failed', capture: { state: 'failed', error: 'HTTP 404', updated: 'x' } })),
  });
  render(<MemoryRouter><QueuePage /></MemoryRouter>);

  expect(await screen.findByText('analyse new refs')).toBeInTheDocument();
  const headings = screen.getAllByRole('heading', { level: 2 }).map(h => h.textContent?.replace(/\s*\d+$/, ''));
  expect(headings).toEqual(['Awaiting analysis', 'Capturing', 'Sign-in needed', 'Capture failed']);
  expect(await screen.findByText('HTTP 404')).toBeInTheDocument();
  expect(new URL(String(fetchMock.mock.calls[0]![0]), 'http://x').searchParams.get('status')).toBe('needs_attention');

  expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', 'design-curation-signin://ref/3');
  expect(screen.getByText(/Opens the site in a sign-in window/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Retry capture' })).toBeInTheDocument();
});

test('pasting comma-separated tags adds each one; Enter while composing adds nothing', async () => {
  let current = photo;
  const fetchMock = mockFetch({
    '/api/refs/2': () => detail(current),
    'PATCH /api/refs/2': init => {
      current = { ...current, ...JSON.parse(String(init?.body)) as Partial<RefFrontMatter> };
      return { fm: current };
    },
  });
  renderDetail(2);

  const input = await screen.findByRole('textbox', { name: 'Add a tag' });
  fireEvent.change(input, { target: { value: 'grain, dusk,film, half' } });
  await waitFor(() => expect(calls(fetchMock, 'PATCH', '/api/refs/2')).toHaveLength(1));
  // "film" is already there; the unfinished last part stays in the field.
  expect(JSON.parse(String(calls(fetchMock, 'PATCH', '/api/refs/2')[0]![1]?.body)))
    .toEqual({ tags: ['film', 'warm', 'window-light', 'grain', 'dusk'] });
  await waitFor(() => expect(input).toHaveValue('half'));

  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  expect(calls(fetchMock, 'PATCH', '/api/refs/2')).toHaveLength(1);
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(calls(fetchMock, 'PATCH', '/api/refs/2')).toHaveLength(2));
});

test('a source link that is not http(s) is not made a link', async () => {
  const unsafe = { ...photo, source: { kind: 'link' as const, platform: 'website' as const, url: 'javascript:alert(1)' } };
  mockFetch({ '/api/refs/2': () => detail(unsafe as RefFrontMatter) });
  renderDetail(2);

  expect(await screen.findByRole('heading', { level: 1, name: 'Winter Window' })).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: /Open source/ })).not.toBeInTheDocument();
  for (const link of screen.queryAllByRole('link')) expect(link.getAttribute('href')).not.toMatch(/^javascript:/i);
});

test('sourceLink falls back to the page an upload was found on', () => {
  const upload = { ...photo, source: { kind: 'upload' as const, platform: 'upload' as const, file_name: 'a.png', page_url: 'https://site.test/work' } };
  expect(sourceLink(upload as RefFrontMatter)).toBe('https://site.test/work');
  const unsafe = { ...upload, source: { ...upload.source, page_url: 'javascript:alert(1)' } };
  expect(sourceLink(unsafe as RefFrontMatter)).toBeUndefined();
});

test('a proposed family can be accepted and merged', async () => {
  const proposed = families[1]!;
  const fetchMock = mockFetch({
    '/api/families/print-tech-paper': () => proposed,
    '/api/refs': () => [],
    'POST /api/families/print-tech-paper/accept': () => ({ ...proposed, status: 'accepted' }),
    'POST /api/families/print-tech-paper/merge': () => ({ ok: true }),
    '/api/families/warm-film-light': () => families[0],
  });
  render(
    <MemoryRouter initialEntries={['/family/print-tech-paper']}>
      <Routes><Route path="/family/:slug" element={<FamilyPage families={families} />} /></Routes>
    </MemoryRouter>,
  );

  expect(await screen.findByRole('heading', { level: 1, name: /Print-Tech Paper/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
  await waitFor(() => expect(calls(fetchMock, 'POST', '/api/families/print-tech-paper/accept')).toHaveLength(1));

  fireEvent.click(screen.getByRole('button', { name: 'Merge into…' }));
  fireEvent.change(screen.getByLabelText('Merge into'), { target: { value: 'warm-film-light' } });
  fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
  // Merging removes the family, so it waits for a confirm.
  const dialog = await screen.findByRole('alertdialog', { name: 'Merge into Warm Film Light?' });
  expect(within(dialog).getByText(/its 0 refs move to “Warm Film Light”/)).toBeInTheDocument();
  expect(calls(fetchMock, 'POST', '/api/families/print-tech-paper/merge')).toHaveLength(0);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
  fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Merge' }));
  expect(await screen.findByRole('heading', { level: 1, name: /Warm Film Light/ })).toBeInTheDocument();
  expect(calls(fetchMock, 'POST', '/api/families/print-tech-paper/merge')).toHaveLength(1);
  const [, init] = calls(fetchMock, 'POST', '/api/families/print-tech-paper/merge')[0]!;
  expect(JSON.parse(String(init?.body))).toEqual({ into: 'warm-film-light' });
});

test('search sends the query and filters', async () => {
  const fetchMock = mockFetch({ '/api/refs': () => [] });
  render(
    <MemoryRouter initialEntries={['/search?q=grain']}>
      <Routes><Route path="/search" element={<SearchPage families={families} />} /></Routes>
    </MemoryRouter>,
  );

  expect(await screen.findByText('Nothing matches')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'photography' } });
  await waitFor(() => {
    const last = new URL(String(fetchMock.mock.calls.at(-1)![0]), 'http://x').searchParams;
    expect(last.get('q')).toBe('grain');
    expect(last.get('category')).toBe('photography');
  });
  expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveValue('grain');
});

function renderTwoItems(routes: Record<string, () => unknown> = {}) {
  const fm = minimalRef({
    id: 3,
    slug: 'site',
    title: 'Site',
    category: 'web',
    source: { kind: 'link', platform: 'website', url: 'https://site.test/' },
    capture: { state: 'done', updated: '2026-11-13T09:05:00.000Z' },
    items: [
      {
        n: 2,
        added: '2026-11-13T09:06:00.000Z',
        title: 'Pricing',
        note: 'The tier table',
        source: { kind: 'link', platform: 'website', url: 'https://site.test/pricing' },
        capture: { state: 'failed', error: 'Page gone', updated: '2026-11-13T09:07:00.000Z' },
      },
    ],
  });
  const media = (base: string) => [`/media/0003-site/${base}capture/desktop.png`];
  const fetch = mockFetch({
    '/api/refs/3': () => detail(fm, { capture: media('') }, [
      { n: 2, files: { base: 'items/2', capture: media('items/2/'), frames: null, source: [] } },
    ]),
    ...routes,
  });
  renderDetail(3);
  return { fetch, media, shown: () => screen.getByRole('img', { name: /Site, desktop capture/ }).getAttribute('src') };
}

const progressBar = () => document.querySelector('.item-tab__progress');

test('a ref with several items shows them as a strip, each with its own media, and can remove an added one', async () => {
  const { fetch, media, shown } = renderTwoItems({ 'DELETE /api/refs/3/items/2': () => ({ ok: true }) });

  const carousel = await screen.findByRole('region', { name: '2 items in this ref' });
  const tabs = within(within(carousel).getByRole('list', { name: 'Items' })).getAllByRole('button');
  expect(tabs.map(tab => tab.textContent)).toEqual(['1site.test', '2/pricingFailed']);
  expect(shown()).toBe(media('')[0]);

  fireEvent.click(tabs[1]!);
  expect(shown()).toBe(media('items/2/')[0]);
  expect(screen.getByText('The tier table')).toBeInTheDocument();
  expect(screen.getByText('Page gone')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /Source · site\.test\/pricing/ })).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Remove item 2 from this ref' }));
  fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Remove item 2?' })).getByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(calls(fetch, 'DELETE', '/api/refs/3/items/2')).toHaveLength(1));
});

test('the items play as a carousel that moves on by itself, holds under the pointer, and stops once the user steps', async () => {
  const { media, shown } = renderTwoItems();
  await screen.findByRole('region', { name: '2 items in this ref' });
  expect(screen.getByText('1 / 2')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Pause' })).toHaveAttribute('aria-pressed', 'true');

  // The bar on the shown item is the clock: when it fills, the next item shows.
  fireEvent.animationEnd(progressBar()!);
  expect(shown()).toBe(media('items/2/')[0]);
  expect(screen.getByText('2 / 2')).toBeInTheDocument();

  // The pointer on the media holds it.
  const slide = screen.getByRole('group', { name: 'Item 2 of 2' });
  fireEvent.pointerEnter(slide);
  expect(progressBar()).toHaveAttribute('data-running', 'false');
  fireEvent.pointerLeave(slide);
  expect(progressBar()).toHaveAttribute('data-running', 'true');

  // Stepping through by hand stops it for good; Play starts it again.
  fireEvent.click(screen.getByRole('button', { name: 'Next item' }));
  expect(shown()).toBe(media('')[0]);
  expect(progressBar()).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  expect(progressBar()).toHaveAttribute('data-running', 'true');
});

test('the carousel doesn\'t play by itself for someone who asked for reduced motion', async () => {
  const matchMedia = vi.fn((query: string) => ({ matches: query.includes('reduce'), media: query, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('matchMedia', matchMedia);
  try {
    renderTwoItems();
    await screen.findByRole('region', { name: '2 items in this ref' });
    expect(screen.getByRole('button', { name: 'Play' })).toHaveAttribute('aria-pressed', 'false');
    expect(progressBar()).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

test('"Add more" opens the add dialog for this ref', async () => {
  mockFetch({ '/api/refs/2': () => detail(photo) });
  renderDetail(2);
  fireEvent.click(await screen.findByRole('button', { name: 'Add more' }));
  expect(screen.getByRole('dialog', { name: 'Add to “Winter Window”' })).toBeInTheDocument();
});

const GUIDE = [
  '# Exploded view',
  '',
  'The parts fly apart and settle.',
  '',
  '## What happens',
  '',
  'Frame 0 to 30: the shell lifts.',
  '',
  '## Parameters',
  '',
  '| Name | Value | Feel |',
  '| --- | --- | --- |',
  '| lift | 120px | higher feels lighter |',
  '',
  '## Pitfalls',
  '',
  '<script>window.hacked = true</script>',
  '',
  '<img src="x" onerror="window.hacked = true">',
  '',
  '[bad link](javascript:alert(1)) and [good link](https://example.com/doc)',
].join('\n');

const recipeFm = () => ({
  ...motionRef().fm,
  recipe: {
    made_with: ['remotion'], key: 'shotcraft/exploded-view', credit: 'Video Shotcraft', licence: 'Apache-2.0',
    upstream: 'https://github.com/example/shotcraft/blob/abc/ExplodedView.tsx', updated: '2026-12-11T00:00:00.000Z',
  },
});
const recipeDetail = (): RefDetail => ({
  ...detail(recipeFm()),
  recipe: {
    guide: GUIDE,
    files: [
      { path: 'src/ExplodedView.tsx', bytes: 2048, url: '/media/0007-pause-film/recipe/code/src/ExplodedView.tsx' },
      { path: 'src/Look.tsx', bytes: 512, url: '/media/0007-pause-film/recipe/code/src/Look.tsx' },
    ],
    zip: '/media/0007-pause-film/recipe/code.zip',
  },
});

test('a ref with a recipe shows the guide, its contents, the code and the zip', async () => {
  mockFetch({ '/api/refs/7': () => recipeDetail() });
  renderDetail(7);
  const section = await screen.findByRole('region', { name: 'Recipe' });
  expect(within(section).getByRole('heading', { level: 2, name: 'Recipe' })).toBeInTheDocument();
  expect(within(section).getByText(/Video Shotcraft/)).toBeInTheDocument();
  expect(within(section).getByRole('link', { name: /Apache-2.0/ })).toHaveAttribute('href', recipeFm().recipe.upstream);

  const jumps = within(section).getByRole('navigation', { name: 'Recipe contents' });
  expect(within(jumps).getAllByRole('link').map(a => a.textContent)).toEqual(['What happens', 'Parameters', 'Pitfalls']);

  const table = await within(section).findByRole('table');
  expect(table.closest('.recipe__table')).not.toBeNull();
  expect(within(table).getByRole('cell', { name: '120px' })).toBeInTheDocument();

  expect(within(section).getByRole('link', { name: /src\/ExplodedView\.tsx/ })).toHaveAttribute('href', '/media/0007-pause-film/recipe/code/src/ExplodedView.tsx');
  expect(within(section).getByRole('link', { name: /Download \.zip/ })).toHaveAttribute('href', '/media/0007-pause-film/recipe/code.zip');
});

test('the guide starts folded, and a jump link unfolds it', async () => {
  mockFetch({ '/api/refs/7': () => recipeDetail() });
  renderDetail(7);
  const section = await screen.findByRole('region', { name: 'Recipe' });
  const toggle = within(section).getByRole('button', { name: 'Show all' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(within(section).getByRole('link', { name: 'Parameters' }));
  expect(within(section).getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
  expect(await within(section).findByRole('heading', { name: 'Parameters' })).toHaveAttribute('id', 'recipe-parameters');
});

test('a guide cannot run scripts or javascript: links', async () => {
  mockFetch({ '/api/refs/7': () => recipeDetail() });
  const { container } = renderDetail(7);
  const section = await screen.findByRole('region', { name: 'Recipe' });
  await within(section).findByRole('table');
  expect(container.querySelector('script')).toBeNull();
  expect(container.querySelector('img[onerror]')).toBeNull();
  expect((window as { hacked?: boolean }).hacked).toBeUndefined();
  const bad = within(section).getByText('bad link');
  expect(bad.closest('a')?.getAttribute('href') ?? '').not.toMatch(/javascript/i);
  expect(within(section).getByRole('link', { name: 'good link' })).toHaveAttribute('href', 'https://example.com/doc');
});

test('Copy recipe copies the guide; a ref without a recipe has neither the section nor the button', async () => {
  mockFetch({ '/api/refs/7': () => recipeDetail(), '/api/refs/2': () => detail(photo) });
  renderDetail(7);
  fireEvent.click(await screen.findByRole('button', { name: 'Copy recipe' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(GUIDE));
  cleanup();

  renderDetail(2);
  expect(await screen.findByRole('heading', { level: 1, name: 'Winter Window' })).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Recipe' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Copy recipe' })).toBeNull();
});
