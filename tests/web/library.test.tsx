import '@testing-library/jest-dom/vitest';
import { afterEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { RefCard as Card } from '../../src/core/searchIndex.ts';
import App from '../../web/src/App.tsx';
import { PREVIEW_DELAY_MS, RefCard } from '../../web/src/components/RefCard.tsx';
import { AddRefModal } from '../../web/src/components/AddRefModal.tsx';
import { ServerDown } from '../../web/src/components/ServerDown.tsx';
import { FamilyChips } from '../../web/src/components/FamilyChips.tsx';
import { requestLocalStart } from '../../web/src/localServer.ts';

// jsdom serves the app from localhost, which counts as this computer: the start link is a spy here.
vi.mock('../../web/src/localServer.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../../web/src/localServer.ts')>()),
  requestLocalStart: vi.fn(),
}));

type Handler = (init: RequestInit | undefined, url: URL) => unknown;

/**
 * Replaces `fetch`. Keys are a pathname, optionally prefixed with a method ("POST /api/refs").
 * A handler returns a Response, or a value sent as 200 JSON; a handler that throws makes fetch reject.
 */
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

const card: Card = {
  id: 3,
  slug: 'figma-3d',
  title: 'Figma 3D',
  category: 'motion',
  tags: [],
  status: 'analysed',
  capture_state: 'done',
  thumb: 'refs/0003-figma-3d/thumb.webp',
  added: '2026-11-13T09:00:00.000Z',
  hexes: [],
};

const stats = {
  total: 2,
  byCategory: { web: 1, app: 0, photography: 1, videography: 0, graphic: 0, motion: 0 },
  byFamily: { 'print-tech-paper': 1 },
  pending: 1,
  needsAttention: 1,
};

const families = [
  {
    slug: 'print-tech-paper', name: 'Print-Tech Paper', idea: 'x', traits: [], how_to_apply: [],
    status: 'proposed', created: '2026-11-13T09:00:00.000Z', members: [1],
  },
];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('on this computer, a server that is down is started through the starter link, once', async () => {
  vi.mocked(requestLocalStart).mockClear();
  mockFetch({ '/api/stats': () => { throw new TypeError('Failed to fetch'); } });
  render(<App />);
  expect(await screen.findByText('Starting your library…')).toBeInTheDocument();
  expect(requestLocalStart).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/tick/)).toHaveTextContent('If your browser asks whether to open Design Curation Starter, tick Always allow and click Open.');
  expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Start library' }));
  expect(requestLocalStart).toHaveBeenCalledTimes(2);
});

test('a start that stalls says how to repair the install', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  mockFetch({ '/api/stats': () => { throw new TypeError('Failed to fetch'); } });
  render(<App />);
  await screen.findByText('Starting your library…');
  await act(async () => { await vi.advanceTimersByTimeAsync(21_000); });
  expect(screen.getByText("Your library isn't running")).toBeInTheDocument();
  expect(screen.getByText('pnpm run install-local')).toBeInTheDocument();
});

test('served from a home server, the down page says how to start the server', () => {
  render(<ServerDown onRetry={() => undefined} checking={false} local={false} />);
  expect(screen.getByText("Library server isn't running")).toBeInTheDocument();
  expect(screen.getByText('docker start design-curation')).toBeInTheDocument();
  expect(screen.getByText('pnpm run start')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Start library' })).not.toBeInTheDocument();
});

test('server-down state retries and recovers', async () => {
  let up = false;
  mockFetch({
    '/api/stats': () => { if (!up) throw new TypeError('Failed to fetch'); return stats; },
    '/api/families': () => families,
    '/api/refs': () => [],
  });
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  await screen.findByText('Checking again every second');
  up = true;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByRole('navigation', { name: 'Categories' })).toBeInTheDocument();
  expect(screen.queryByText('Starting your library…')).not.toBeInTheDocument();
});

test('App renders the library: counts, tabs, family chips and cards', async () => {
  mockFetch({
    '/api/stats': () => stats,
    '/api/families': () => families,
    '/api/refs': () => [
      { ...card, id: 1, title: 'Stillpage', category: 'web', family: 'print-tech-paper', tags: ['halftone'] },
      { ...card, id: 2, title: 'Dusk Rooftop', category: 'photography', status: 'pending', tags: [] },
    ],
  });
  render(<App />);
  expect(await screen.findByText('Stillpage')).toBeInTheDocument();
  expect(screen.getByText('2 refs · 1 family')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /1 awaiting analysis/ })).toHaveAttribute('href', '/queue');
  const tabs = screen.getByRole('navigation', { name: 'Categories' });
  expect(within(tabs).getByRole('link', { name: /Photography\s*1/ })).toHaveAttribute('href', '/photography');
  expect(within(tabs).getByRole('link', { name: /Motion Graphics\s*0/ })).toBeInTheDocument();
  const chips = screen.getByRole('group', { name: 'Families' });
  expect(within(chips).getByRole('button', { name: /Print-Tech Paper.*proposed/ })).toBeInTheDocument();
  expect(within(chips).getByRole('button', { name: /Unsorted\s*1/ })).toBeInTheDocument();

  fireEvent.click(within(chips).getByRole('button', { name: /Unsorted/ }));
  expect(screen.queryByText('Stillpage')).not.toBeInTheDocument();
  expect(screen.getByText('Dusk Rooftop')).toBeInTheDocument();
  expect(screen.getByText('01 / 1')).toBeInTheDocument();
});

test('the awaiting link is hidden when nothing is pending', async () => {
  mockFetch({ '/api/stats': () => ({ ...stats, pending: 0 }), '/api/families': () => [], '/api/refs': () => [] });
  render(<App />);
  expect(await screen.findByText('2 refs · 0 families')).toBeInTheDocument();
  expect(screen.queryByText(/awaiting analysis/)).not.toBeInTheDocument();
});

test('RefCard shows 3 tags then +N and the awaiting badge', () => {
  render(
    <MemoryRouter>
      <RefCard card={{ ...card, tags: ['a', 'b', 'c', 'd', 'e'], status: 'pending', capture_state: 'done' }} index={1} total={79} />
    </MemoryRouter>,
  );
  expect(screen.getByText('+2')).toBeInTheDocument();
  expect(screen.getByText('AWAITING ANALYSIS')).toBeInTheDocument();
  expect(screen.getByText('01 / 79')).toBeInTheDocument();
  expect(screen.getByText('motion · a')).toBeInTheDocument();
  expect(screen.getByText('◇ Unsorted')).toBeInTheDocument();
  expect(screen.getByRole('link')).toHaveAttribute('href', '/ref/3');
  expect(document.querySelector('img')).toHaveAttribute('src', '/media/0003-figma-3d/thumb.webp');
});

test.each([
  [{ status: 'pending', capture_state: 'capturing' }, 'CAPTURING…'],
  [{ status: 'pending', capture_state: 'queued' }, 'CAPTURING…'],
  [{ status: 'pending', capture_state: 'signin_needed' }, 'SIGN-IN NEEDED'],
  [{ status: 'capture_failed', capture_state: 'failed' }, 'CAPTURE FAILED'],
] as const)('RefCard badge for %o', (state, badge) => {
  render(<MemoryRouter><RefCard card={{ ...card, ...state }} index={2} total={3} /></MemoryRouter>);
  expect(screen.getByText(badge)).toBeInTheDocument();
});

test('RefCard shows the family name and no badge once analysed', () => {
  render(
    <MemoryRouter>
      <RefCard card={{ ...card, family: 'print-tech-paper', tags: ['grain'] }} familyName="Print-Tech Paper" index={12} total={79} />
    </MemoryRouter>,
  );
  expect(screen.getByText('◆ Print-Tech Paper')).toBeInTheDocument();
  expect(screen.getByText('12 / 79')).toBeInTheDocument();
  expect(screen.queryByText(/AWAITING|CAPTURING|FAILED|SIGN-IN/)).not.toBeInTheDocument();
});

const modalProps = () => ({ onClose: vi.fn(), onCreated: vi.fn(), onOpenExisting: vi.fn() });

test('AddRefModal pre-selects Motion Graphics for whatships links', async () => {
  const fetch = mockFetch({
    '/api/detect': () => ({ platform: 'whatships', defaultCategory: 'motion', strategy: 'whatships' }),
  });
  render(<AddRefModal {...modalProps()} />);
  fireEvent.change(screen.getByLabelText(/^Links/), { target: { value: 'https://whatships.com/videos/figma-3d-transforms/' } });
  await waitFor(() => expect(screen.getByLabelText('Category')).toHaveValue('motion'));
  const detectUrl = new URL(String(fetch.mock.calls[0]![0]), 'http://x');
  expect(detectUrl.searchParams.get('url')).toBe('https://whatships.com/videos/figma-3d-transforms/');
});

test('AddRefModal shows duplicate choice on 409', async () => {
  const posts: FormData[] = [];
  mockFetch({
    '/api/detect': () => ({ platform: 'website', defaultCategory: 'web', strategy: 'website' }),
    'POST /api/refs': init => {
      const body = init!.body as FormData;
      posts.push(body);
      return body.get('force') === '1' ? json({ id: 9 }, 201) : json({ duplicateOf: 7 }, 409);
    },
  });
  const props = modalProps();
  render(<AddRefModal {...props} />);
  fireEvent.change(screen.getByLabelText(/^Links/), { target: { value: 'https://example.com/?utm_source=x' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save to library' }));
  expect(await screen.findByText('Already in your library')).toBeInTheDocument();
  expect(posts[0]!.get('url')).toBe('https://example.com/?utm_source=x');
  expect(posts[0]!.get('category')).toBe('web');

  fireEvent.click(screen.getByRole('button', { name: 'Open it' }));
  expect(props.onOpenExisting).toHaveBeenCalledWith(7);

  fireEvent.click(screen.getByRole('button', { name: 'Add anyway' }));
  await waitFor(() => expect(props.onCreated).toHaveBeenCalledWith([9]));
  expect(posts[1]!.get('force')).toBe('1');
});

test('AddRefModal pre-fills the category from the file type', async () => {
  mockFetch({});
  const { unmount } = render(
    <AddRefModal {...modalProps()} seed={{ files: [new File(['x'], 'shot.png', { type: 'image/png' })] }} />,
  );
  expect(screen.getByLabelText('Category')).toHaveValue('photography');
  expect(screen.getByText('shot.png')).toBeInTheDocument();
  unmount();
  render(<AddRefModal {...modalProps()} seed={{ files: [new File(['x'], 'clip.mov', { type: '' })] }} />);
  expect(screen.getByLabelText('Category')).toHaveValue('videography');
});

test('AddRefModal sends file, title, note and category', async () => {
  let sent: FormData | undefined;
  mockFetch({ 'POST /api/refs': init => { sent = init!.body as FormData; return json({ id: 4 }, 201); } });
  const props = modalProps();
  render(<AddRefModal {...props} seed={{ files: [new File(['x'], 'shot.png', { type: 'image/png' })] }} />);
  fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'graphic' } });
  fireEvent.change(screen.getByLabelText(/Title/), { target: { value: 'Poster' } });
  fireEvent.change(screen.getByLabelText(/Note/), { target: { value: 'the grid' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save to library' }));
  await waitFor(() => expect(props.onCreated).toHaveBeenCalledWith([4]));
  expect(sent!.get('category')).toBe('graphic');
  expect(sent!.get('title')).toBe('Poster');
  expect(sent!.get('note')).toBe('the grid');
  expect((sent!.get('file') as File).name).toBe('shot.png');
  expect(sent!.has('range_start')).toBe(false);
});

test('AddRefModal keeps several links and files together as one ref by default', async () => {
  const created: FormData[] = [];
  const added: FormData[] = [];
  mockFetch({
    '/api/detect': () => ({ platform: 'website', defaultCategory: 'web', strategy: 'website' }),
    'POST /api/refs': init => { created.push(init!.body as FormData); return json({ id: 12 }, 201); },
    'POST /api/refs/12/items': init => { added.push(init!.body as FormData); return json({ id: 12, n: added.length + 1 }, 201); },
  });
  const props = modalProps();
  render(<AddRefModal {...props} seed={{ files: [new File(['x'], 'detail.png', { type: 'image/png' })] }} />);
  fireEvent.change(screen.getByLabelText(/^Links/), { target: { value: 'https://site.test/\nhttps://site.test/pricing\n' } });
  expect(screen.getByLabelText(/Keep together as one ref/)).toBeChecked();
  fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'web' } });
  fireEvent.change(screen.getByLabelText(/Title/), { target: { value: 'Site' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save to library' }));

  await waitFor(() => expect(props.onCreated).toHaveBeenCalledWith([12]));
  expect(created).toHaveLength(1);
  expect(created[0]!.get('url')).toBe('https://site.test/');
  expect(created[0]!.get('title')).toBe('Site');
  expect(added.map(f => f.get('url') ?? (f.get('file') as File).name)).toEqual(['https://site.test/pricing', 'detail.png']);
});

test('AddRefModal makes one ref each when "Keep together" is off', async () => {
  let next = 20;
  mockFetch({ 'POST /api/refs': () => json({ id: next++ }, 201) });
  const props = modalProps();
  render(<AddRefModal {...props} />);
  fireEvent.change(screen.getByLabelText(/^Links/), { target: { value: 'https://a.test/ https://b.test/' } });
  fireEvent.click(screen.getByLabelText(/Keep together as one ref/));
  fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'web' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save to library' }));
  await waitFor(() => expect(props.onCreated).toHaveBeenCalledWith([20, 21]));
});

test('AddRefModal adds to an existing ref without asking for a category', async () => {
  const added: FormData[] = [];
  mockFetch({
    'POST /api/refs/5/items': init => {
      added.push(init!.body as FormData);
      return added.length === 1 ? json({ id: 5, n: 2 }, 201) : json({ duplicateOf: 5 }, 409);
    },
  });
  const props = modalProps();
  render(<AddRefModal {...props} target={{ id: 5, title: 'Stillpage' }} />);
  expect(screen.getByRole('dialog', { name: 'Add to “Stillpage”' })).toBeInTheDocument();
  expect(screen.queryByLabelText('Category')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText(/^Links/), { target: { value: 'https://site.test/about\nhttps://site.test/' } });
  fireEvent.change(screen.getByLabelText(/Note/), { target: { value: 'the footer' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add to ref' }));
  // One already in the ref counts as there.
  await waitFor(() => expect(props.onCreated).toHaveBeenCalledWith([5]));
  expect(added.map(f => [f.get('url'), f.get('note')])).toEqual([
    ['https://site.test/about', 'the footer'],
    ['https://site.test/', 'the footer'],
  ]);
});

test('a card plays its preview video under the pointer and goes back to its image when the pointer leaves', () => {
  vi.useFakeTimers();
  const { container } = render(
    <MemoryRouter><RefCard card={{ ...card, preview: 'refs/0003-figma-3d/capture/scroll.mp4' }} index={1} total={1} /></MemoryRouter>,
  );
  const link = screen.getByRole('link');
  const video = () => container.querySelector('video');

  // A pointer passing over loads nothing; one that rests plays the video, muted, looping.
  fireEvent.pointerEnter(link, { pointerType: 'mouse' });
  fireEvent.pointerLeave(link, { pointerType: 'mouse' });
  act(() => vi.advanceTimersByTime(PREVIEW_DELAY_MS));
  expect(video()).toBeNull();
  fireEvent.pointerEnter(link, { pointerType: 'mouse' });
  act(() => vi.advanceTimersByTime(PREVIEW_DELAY_MS));
  expect(video()).toHaveAttribute('src', '/media/0003-figma-3d/capture/scroll.mp4');
  expect(video()!.muted).toBe(true);
  expect(video()).toHaveAttribute('loop');

  // The image stays in view until the video is really playing.
  expect(video()).toHaveAttribute('data-playing', 'false');
  fireEvent.playing(video()!);
  expect(video()).toHaveAttribute('data-playing', 'true');
  expect(container.querySelector('img')).toHaveAttribute('src', '/media/0003-figma-3d/thumb.webp');

  fireEvent.pointerLeave(link, { pointerType: 'mouse' });
  expect(video()).toBeNull();
  expect(container.querySelector('img')).toHaveAttribute('src', '/media/0003-figma-3d/thumb.webp');

  // Keyboard focus plays it too; a touch (a tap that opens the ref) doesn't.
  fireEvent.focus(link);
  act(() => vi.advanceTimersByTime(PREVIEW_DELAY_MS));
  expect(video()).not.toBeNull();
  fireEvent.blur(link);
  fireEvent.pointerEnter(link, { pointerType: 'touch' });
  act(() => vi.advanceTimersByTime(PREVIEW_DELAY_MS));
  expect(video()).toBeNull();
});

test('a card without a preview video only shows its image under the pointer', () => {
  vi.useFakeTimers();
  const { container } = render(<MemoryRouter><RefCard card={card} index={1} total={1} /></MemoryRouter>);
  fireEvent.pointerEnter(screen.getByRole('link'), { pointerType: 'mouse' });
  act(() => vi.advanceTimersByTime(PREVIEW_DELAY_MS));
  expect(container.querySelector('video')).toBeNull();
  expect(container.querySelector('img')).toHaveAttribute('src', '/media/0003-figma-3d/thumb.webp');
});

test('a card says how many items its ref holds', () => {
  render(<MemoryRouter><RefCard card={{ ...card, items: 3 }} index={1} total={1} /></MemoryRouter>);
  expect(screen.getByText('3 items')).toBeInTheDocument();
});

test('pasting a link outside inputs opens AddRefModal pre-filled', async () => {
  mockFetch({
    '/api/stats': () => stats,
    '/api/families': () => [],
    '/api/refs': () => [],
    '/api/detect': () => ({ platform: 'youtube', defaultCategory: 'videography', strategy: 'video' }),
  });
  render(<App />);
  await screen.findByText('2 refs · 0 families');
  const paste = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
  paste.clipboardData = { files: [], items: [], getData: (t: string) => (t === 'text/plain' ? ' https://youtu.be/abc ' : '') };
  act(() => { document.body.dispatchEvent(paste); });
  const dialog = await screen.findByRole('dialog', { name: 'Add a ref' });
  expect(within(dialog).getByLabelText(/^Links/)).toHaveValue('https://youtu.be/abc');
  await waitFor(() => expect(within(dialog).getByLabelText('Category')).toHaveValue('videography'));
});

/** Stands in for the browser's EventSource so a test can push library events. */
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static readonly CLOSED = 2;
  readyState = 1;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  listeners = new Map<string, ((message: { data: string }) => void)[]>();
  url: string;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, cb: (message: { data: string }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), cb]);
  }
  close() {
    this.readyState = FakeEventSource.CLOSED;
  }
  push(type: string, data: unknown) {
    for (const cb of this.listeners.get(type) ?? []) cb({ data: JSON.stringify(data) });
  }
}

test('a failed refresh after loading keeps the library and the open import, under a slim bar', async () => {
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  let up = true;
  mockFetch({
    '/api/stats': () => { if (!up) throw new TypeError('Failed to fetch'); return stats; },
    '/api/families': () => families,
    '/api/refs': () => [{ ...card, id: 1, title: 'Stillpage', category: 'web' }],
  });
  render(<App />);
  expect(await screen.findByText('Stillpage')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /Add ref/ }));
  const dialog = screen.getByRole('dialog', { name: 'Add a ref' });
  fireEvent.change(within(dialog).getByLabelText(/Note/), { target: { value: 'half typed' } });

  up = false;
  expect(FakeEventSource.instances).toHaveLength(1);
  act(() => FakeEventSource.instances[0]!.push('ref', { type: 'ref', id: 1 }));

  expect(await screen.findByText('Server unreachable — retrying')).toBeInTheDocument();
  expect(screen.queryByText('Starting your library…')).not.toBeInTheDocument();
  expect(screen.getByText('Stillpage')).toBeInTheDocument();
  expect(screen.getByRole('dialog', { name: 'Add a ref' })).toBe(dialog);
  expect(within(dialog).getByLabelText(/Note/)).toHaveValue('half typed');

  up = true;
  act(() => FakeEventSource.instances[0]!.push('counts', { type: 'counts' }));
  await waitFor(() => expect(screen.queryByText('Server unreachable — retrying')).not.toBeInTheDocument());
  expect(within(dialog).getByLabelText(/Note/)).toHaveValue('half typed');
});

test('AddRefModal ignores Escape and backdrop clicks while saving', async () => {
  let finish: (response: Response) => void = () => undefined;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
  const props = modalProps();
  const { container } = render(<AddRefModal {...props} seed={{ files: [new File(['x'], 'shot.png', { type: 'image/png' })] }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Save to library' }));
  expect(await screen.findByRole('button', { name: 'Saving…' })).toBeDisabled();

  fireEvent.keyDown(document, { key: 'Escape' });
  fireEvent.mouseDown(container.querySelector('.modal-backdrop')!);
  expect(props.onClose).not.toHaveBeenCalled();

  finish(json({ id: 4 }, 201));
  await waitFor(() => expect(props.onCreated).toHaveBeenCalledWith([4]));
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(props.onClose).toHaveBeenCalledTimes(1);
});

const familyList = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ slug: `f-${i + 1}`, name: `Family ${i + 1}`, count: 1, proposed: false }));
const familyButtons = () =>
  within(screen.getByRole('group', { name: 'Families' })).getAllByRole('button').filter(b => b.hasAttribute('aria-pressed'));

test('FamilyChips shows twelve families without a toggle', () => {
  render(<FamilyChips total={12} families={familyList(12)} unsorted={1} active={null} onSelect={() => {}} />);
  expect(familyButtons().map(b => b.textContent)).toHaveLength(14); // All, 12 families, Unsorted
  expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
});

test('FamilyChips collapses a long list behind Show all, and keeps the active family in view', () => {
  const onSelect = vi.fn();
  const { rerender } = render(<FamilyChips total={30} families={familyList(30)} unsorted={2} active={null} onSelect={onSelect} />);
  const names = () => familyButtons().map(b => b.textContent ?? '');
  expect(names()).toHaveLength(14);
  expect(names()[0]).toMatch(/^All/);
  expect(names().at(-1)).toMatch(/Unsorted/);
  expect(names().some(n => n.startsWith('Family 13 '))).toBe(false);

  const toggle = screen.getByRole('button', { name: 'Show all 30' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(toggle);
  expect(names()).toHaveLength(32);
  expect(screen.getByRole('button', { name: 'Show fewer' })).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }));
  expect(names()).toHaveLength(14);

  rerender(<FamilyChips total={30} families={familyList(30)} unsorted={2} active="f-25" onSelect={onSelect} />);
  expect(names().some(n => n.startsWith('Family 25 '))).toBe(true);
  expect(screen.getByRole('button', { name: /Family 25/ })).toHaveAttribute('aria-pressed', 'true');
});
