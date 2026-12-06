import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { TabSession } from '../../extension/src/content/session.ts';
import { answerOrStall, bootPanel, hostTargetOrigin, panelController, resolveMedia, UPLOAD_STALL_MS } from '../../extension/src/panel/panel.ts';
import type { BootEnv, PanelDeps } from '../../extension/src/panel/panel.ts';
import type { SaveResult } from '../../extension/src/shared/api.ts';
import { guessCategory } from '../../extension/src/shared/categories.ts';
import type { PanelInit } from '../../extension/src/shared/messages.ts';

const pageInit: PanelInit = { kind: 'page', tabUrl: 'https://example.com/work', pageTitle: 'Example work', url: 'https://example.com/work' };

function setup(init: PanelInit, result: SaveResult = { kind: 'saved', id: 42 }, extra: Partial<PanelDeps> = {}) {
  const deps = {
    upload: vi.fn<PanelDeps['upload']>(async () => result),
    remember: vi.fn<PanelDeps['remember']>(),
    openRef: vi.fn<PanelDeps['openRef']>(),
    post: vi.fn<PanelDeps['post']>(),
    store: vi.fn<NonNullable<PanelDeps['store']>>(async () => 'cap-1'),
    discard: vi.fn<NonNullable<PanelDeps['discard']>>(async () => {}),
  };
  panelController(document, init, { ...deps, ...extra });
  return deps;
}

const notes = () => document.querySelector<HTMLTextAreaElement>('textarea[name="notes"]')!;
const pickedChip = () => document.querySelector<HTMLButtonElement>('[data-category][aria-pressed="true"]')!;
const chip = (category: string) => document.querySelector<HTMLButtonElement>(`[data-category="${category}"]`)!;
const button = (text: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === text);
const text = () => document.body.textContent ?? '';
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function key(target: Element, keyName: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  document.body.innerHTML = '';
});
afterEach(() => {
  vi.useRealTimers();
});

describe('saving into an existing ref', () => {
  const search = () => document.querySelector<HTMLInputElement>('input[name="target"]')!;
  const picked = () => document.querySelector<HTMLElement>('.picker')!.dataset.target;
  const options = () => [...document.querySelectorAll('[role="option"]')].map(o => o.textContent);
  const listShown = () => !document.querySelector<HTMLElement>('[role="listbox"]')!.hidden;
  const chipRow = () => document.querySelector<HTMLElement>('.chips')!;
  const library = [{ id: 7, title: 'Site home' }, { id: 3, title: 'Poster' }];
  const findRefs = vi.fn(async (query: string) => library.filter(ref => ref.title.toLowerCase().includes(query.toLowerCase())));

  test('searching the library; picking a ref hides the category and saves into it', async () => {
    const deps = setup(pageInit, { kind: 'saved', id: 7 }, { findRefs });
    expect(picked()).toBe('');
    search().focus();
    await flush();
    expect(listShown()).toBe(true);
    expect(options()).toEqual(['New ref', '#7 · Site home', '#3 · Poster']);
    search().value = 'post';
    search().dispatchEvent(new Event('input'));
    await flush();
    expect(findRefs).toHaveBeenLastCalledWith('post');
    expect(options()).toEqual(['New ref', '#3 · Poster']);
    // Typing aims at the first match, so Enter picks it.
    key(search(), 'Enter');
    expect(picked()).toBe('3');
    expect(search().value).toBe('#3 · Poster');
    expect(listShown()).toBe(false);
    expect(chipRow().hidden).toBe(true);
    expect(document.activeElement).toBe(notes());
    notes().value = 'the about page';
    key(notes(), 'Enter');
    await flush();
    expect(deps.upload.mock.calls[0]![0]).toMatchObject({ into: 3, note: 'the about page', url: pageInit.url });
    expect(text()).toContain('Added to #7');
    expect(deps.remember).not.toHaveBeenCalled();
  });

  test('arrow keys move through the list, Escape closes it without closing the panel, and New ref goes back', async () => {
    const deps = setup(pageInit, undefined, { findRefs });
    search().focus();
    await flush();
    key(search(), 'ArrowDown');
    key(search(), 'ArrowDown');
    expect(search().getAttribute('aria-activedescendant')).toBe('target-option-2');
    const escape = key(search(), 'Escape');
    expect(escape.defaultPrevented).toBe(true);
    expect(listShown()).toBe(false);
    expect(deps.post).not.toHaveBeenCalled();
    key(search(), 'ArrowDown');
    await flush();
    key(search(), 'ArrowDown');
    key(search(), 'Enter');
    expect(picked()).toBe('7');
    search().focus();
    await flush();
    // The list opens on the ref already chosen; the first entry goes back to a new ref.
    expect(search().getAttribute('aria-activedescendant')).toBe('target-option-1');
    document.querySelector<HTMLElement>('#target-option-0')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    expect(picked()).toBe('');
    expect(chipRow().hidden).toBe(false);
  });

  test('the next page of a site saved a moment ago goes into that ref by default', async () => {
    const now = 5_000_000;
    const rememberSave = vi.fn();
    const deps = setup(pageInit, { kind: 'saved', id: 7 }, {
      findRefs,
      lookupRef: async id => library.find(ref => ref.id === id) ?? null,
      recentSaves: [{ id: 7, host: 'example.com', at: now - 60_000 }],
      rememberSave,
      now: () => now,
    });
    expect(picked()).toBe('7');
    await flush();
    expect(search().value).toBe('#7 · Site home');
    key(notes(), 'Enter');
    await flush();
    expect(deps.upload.mock.calls[0]![0]).toMatchObject({ into: 7 });
    expect(rememberSave).toHaveBeenCalledWith({ id: 7, host: 'example.com', at: now });
  });

  test('a ref number finds that ref', async () => {
    setup(pageInit, undefined, { findRefs, lookupRef: async id => (id === 3 ? { id: 3, title: 'Poster' } : null) });
    search().focus();
    search().value = '#3';
    search().dispatchEvent(new Event('input'));
    await flush();
    expect(options()).toEqual(['New ref', '#3 · Poster']);
  });

  test('a remembered ref that was deleted is dropped and forgotten', async () => {
    const now = 5_000_000;
    const forgetSave = vi.fn();
    const deps = setup(pageInit, { kind: 'saved', id: 42 }, {
      findRefs,
      lookupRef: async () => null,
      forgetSave,
      recentSaves: [{ id: 51, host: 'example.com', at: now - 60_000 }],
      now: () => now,
    });
    await flush();
    expect(picked()).toBe('');
    expect(search().value).toBe('');
    expect(chipRow().hidden).toBe(false);
    expect(forgetSave).toHaveBeenCalledWith(51);
    key(notes(), 'Enter');
    await flush();
    expect(deps.upload.mock.calls[0]![0].into).toBeUndefined();
  });

  test('a remembered ref is kept when the library can\'t be asked', async () => {
    const now = 5_000_000;
    setup(pageInit, undefined, {
      lookupRef: async () => undefined,
      recentSaves: [{ id: 7, host: 'example.com', at: now - 60_000 }],
      now: () => now,
    });
    await flush();
    expect(picked()).toBe('7');
  });

  test('a new ref is remembered for its site, so the next page can join it', async () => {
    const rememberSave = vi.fn();
    setup(pageInit, { kind: 'saved', id: 42 }, { rememberSave, now: () => 9 });
    key(notes(), 'Enter');
    await flush();
    expect(rememberSave).toHaveBeenCalledWith({ id: 42, host: 'example.com', at: 9 });
  });

  test('a page already in the chosen ref offers Open only', async () => {
    setup(pageInit, { kind: 'duplicate', id: 7 }, { findRefs });
    search().focus();
    await flush();
    key(search(), 'ArrowDown');
    key(search(), 'Enter');
    key(notes(), 'Enter');
    await flush();
    expect(text()).toContain('Already in #7');
    expect(button('Open')).toBeTruthy();
    expect(button('Save anyway')).toBeUndefined();
  });
});

describe('panelController', () => {
  test('focuses the notes and pre-picks the guessed category', () => {
    setup(pageInit);
    expect(document.activeElement).toBe(notes());
    expect(pickedChip().dataset.category).toBe(guessCategory('page', pageInit.url, {}));
    expect(document.querySelectorAll('[data-category]')).toHaveLength(6);
  });

  test('pre-picks a recognised site and a remembered kind', () => {
    const youtube = 'https://www.youtube.com/watch?v=abc';
    setup({ ...pageInit, kind: 'link', url: youtube });
    expect(pickedChip().dataset.category).toBe(guessCategory('link', youtube, {}));
    expect(pickedChip().dataset.category).toBe('videography');

    document.body.innerHTML = '';
    setup({ ...pageInit }, undefined, { memory: { page: 'app' } });
    expect(pickedChip().dataset.category).toBe('app');
  });

  test('Enter in the notes saves with the category and note', async () => {
    const deps = setup(pageInit);
    chip('motion').click();
    notes().value = 'nice grid';
    const event = key(notes(), 'Enter');
    expect(event.defaultPrevented).toBe(true);
    await flush();
    expect(deps.upload).toHaveBeenCalledTimes(1);
    expect(deps.upload.mock.calls[0]![0]).toMatchObject({ category: 'motion', note: 'nice grid', url: pageInit.url });
  });

  test('Shift+Enter adds a new line instead of saving', async () => {
    const deps = setup(pageInit);
    notes().value = 'first line';
    const event = key(notes(), 'Enter', { shiftKey: true });
    expect(event.defaultPrevented).toBe(false);
    await flush();
    expect(deps.upload).not.toHaveBeenCalled();
  });

  test('a duplicate offers Open and Save anyway, which forces', async () => {
    const deps = setup(pageInit, { kind: 'duplicate', id: 12 });
    notes().value = 'again';
    key(notes(), 'Enter');
    await flush();
    expect(text()).toContain('Already in the library as #12');

    button('Open')!.click();
    expect(deps.openRef).toHaveBeenCalledWith(12);

    deps.upload.mockResolvedValueOnce({ kind: 'saved', id: 13 });
    button('Save anyway')!.click();
    await flush();
    expect(deps.upload).toHaveBeenCalledTimes(2);
    expect(deps.upload.mock.calls[1]![0]).toMatchObject({ category: 'web', note: 'again', force: true });
    expect(text()).toContain('Saved · #13');
  });

  test('an error keeps the notes and chip, shows the message, and Retry sends the same values', async () => {
    const deps = setup(pageInit, { kind: 'error', message: "Can't reach the server at http://design.home", retryable: true });
    chip('graphic').click();
    notes().value = 'keep me';
    key(notes(), 'Enter');
    await flush();

    expect(text()).toContain("Can't reach the server at http://design.home");
    expect(notes().value).toBe('keep me');
    expect(pickedChip().dataset.category).toBe('graphic');
    expect(deps.remember).not.toHaveBeenCalled();

    button('Retry')!.click();
    await flush();
    expect(deps.upload).toHaveBeenCalledTimes(2);
    expect(deps.upload.mock.calls[1]![0]).toEqual(deps.upload.mock.calls[0]![0]);
  });

  test('after saving it shows the id, remembers the category, and closes 3 s later', async () => {
    vi.useFakeTimers();
    const deps = setup(pageInit, { kind: 'saved', id: 42 });
    chip('app').click();
    key(notes(), 'Enter');
    await vi.advanceTimersByTimeAsync(0);

    expect(text()).toContain('Saved · #42');
    expect(deps.remember).toHaveBeenCalledWith('page', 'app');
    expect(deps.post).toHaveBeenCalledWith({ type: 'saved' });
    button('Open')!.click();
    expect(deps.openRef).toHaveBeenCalledWith(42);

    await vi.advanceTimersByTimeAsync(2999);
    expect(deps.post).not.toHaveBeenCalledWith({ type: 'close' });
    await vi.advanceTimersByTimeAsync(1);
    expect(deps.post).toHaveBeenCalledWith({ type: 'close' });
  });

  test('a streamed video offers Save page link by default, and Record it asks the host to record', async () => {
    const videoInit: PanelInit = {
      kind: 'video',
      tabUrl: 'https://example.com/reel',
      pageTitle: 'Reel',
      videoChoice: { primary: 'choose', canRecord: true },
    };
    const deps = setup(videoInit, { kind: 'saved', id: 5 }, { media: async () => null });
    await flush();
    const link = button('Save page link')!;
    expect(link).toBeDefined();
    expect(link.getAttribute('aria-pressed')).toBe('true');
    expect(button('Record it')).toBeDefined();

    // Save sends the page as a link.
    key(notes(), 'Enter');
    await flush();
    expect(deps.upload.mock.calls[0]![0]).toMatchObject({ category: 'videography', url: videoInit.tabUrl });
    expect(deps.upload.mock.calls[0]![0]).not.toHaveProperty('captureId');

    document.body.innerHTML = '';
    const carry = vi.fn<NonNullable<PanelDeps['carry']>>(async () => {});
    const again = setup(videoInit, undefined, { media: async () => null, carry });
    await flush();
    chip('motion').click();
    notes().value = 'the loop at 0:12';
    button('Record it')!.click();
    await flush();
    // The notes and category go to the worker first (never to the host, which the page can read), then the host records.
    expect(carry).toHaveBeenCalledWith({ note: 'the loop at 0:12', category: 'motion', for: 'recording' });
    expect(again.post).toHaveBeenCalledWith({ type: 'record-element' });
    expect(carry.mock.invocationCallOrder[0]!).toBeLessThan(again.post.mock.invocationCallOrder.at(-1)!);
    expect(JSON.stringify(again.post.mock.calls)).not.toContain('0:12');
    expect(again.upload).not.toHaveBeenCalled();
  });

  test('a fetched image is stored, then saved as a file with the page title and URL', async () => {
    const blob = new Blob(['png'], { type: 'image/png' });
    const imageInit: PanelInit = { kind: 'image', tabUrl: 'https://example.com/a', pageTitle: 'A page', fetchUrl: 'https://cdn.example.com/x.png' };
    const deps = setup(imageInit, { kind: 'saved', id: 9 }, { media: async () => blob });
    await flush();
    expect(deps.store).toHaveBeenCalledWith(blob);
    expect(pickedChip().dataset.category).toBe('graphic');
    key(notes(), 'Enter');
    await flush();
    expect(deps.upload.mock.calls[0]![0]).toMatchObject({
      category: 'graphic',
      captureId: 'cap-1',
      title: 'A page',
      pageUrl: 'https://example.com/a',
    });
    expect(deps.upload.mock.calls[0]![0]).not.toHaveProperty('url');
  });

  test("an image that can't be fetched shows an error and keeps the notes", async () => {
    const imageInit: PanelInit = { kind: 'image', tabUrl: 'https://example.com/a', pageTitle: 'A page', fetchUrl: 'https://cdn.example.com/x.png' };
    let resolve!: (b: Blob | null) => void;
    const deps = setup(imageInit, undefined, { media: () => new Promise(r => (resolve = r)) });
    notes().value = 'typed early';
    resolve(null);
    await flush();
    expect(text()).toContain("Couldn't get this image.");
    expect(notes().value).toBe('typed early');
    key(notes(), 'Enter');
    await flush();
    expect(deps.upload).not.toHaveBeenCalled();
  });

  test("an image that can't be fetched but is on screen asks the host to snapshot it instead", async () => {
    const imageInit: PanelInit = { kind: 'image', tabUrl: 'https://example.com/a', pageTitle: 'A page', fetchUrl: 'https://cdn.example.com/x.png', canSnapshot: true };
    let resolve!: (b: Blob | null) => void;
    const carry = vi.fn<NonNullable<PanelDeps['carry']>>(async () => {});
    const deps = setup(imageInit, undefined, { media: () => new Promise(r => (resolve = r)), carry });
    notes().value = 'typed while it loaded';
    chip('photography').click();
    resolve(null);
    await flush();
    expect(carry).toHaveBeenCalledWith({ note: 'typed while it loaded', category: 'photography', for: 'image' });
    expect(deps.post).toHaveBeenCalledWith({ type: 'snapshot-element' });
    expect(text()).not.toContain("Couldn't get this image.");
    expect(deps.upload).not.toHaveBeenCalled();
    // The host is closing it: Esc afterwards doesn't post a second close.
    key(notes(), 'Escape');
    await flush();
    expect(deps.post).toHaveBeenCalledTimes(1);
  });

  test('a stored snapshot shows its preview and saves the capture with the page title and URL', async () => {
    const shot = new Blob(['png'], { type: 'image/png' });
    const snapInit: PanelInit = { kind: 'snapshot', tabUrl: 'https://example.com/a', pageTitle: 'A page', captureId: 'snap-1', mime: 'image/png' };
    const loadCapture = vi.fn(async () => shot);
    const deps = setup(snapInit, { kind: 'saved', id: 11 }, { loadCapture });
    await flush();
    expect(loadCapture).toHaveBeenCalledWith('snap-1');
    expect(document.querySelector('.preview img.media')).not.toBeNull();
    expect(pickedChip().dataset.category).toBe('web');
    key(notes(), 'Enter');
    await flush();
    expect(deps.upload.mock.calls[0]![0]).toMatchObject({ category: 'web', captureId: 'snap-1', title: 'A page', pageUrl: 'https://example.com/a' });
    expect(deps.upload.mock.calls[0]![0]).not.toHaveProperty('url');

    // Closing without saving throws the capture away.
    document.body.innerHTML = '';
    const closed = setup(snapInit, undefined, { loadCapture });
    key(notes(), 'Escape');
    await flush();
    expect(closed.discard).toHaveBeenCalledWith('snap-1');
  });

  test('a carried note and category pre-fill the replacement panel instead of the guess', async () => {
    const shot = new Blob(['png'], { type: 'image/png' });
    const init: PanelInit = {
      kind: 'image',
      tabUrl: 'https://example.com/a',
      pageTitle: 'A page',
      captureId: 'snap-1',
      mime: 'image/png',
      carry: { note: 'typed before the fallback', category: 'photography' },
    };
    const deps = setup(init, { kind: 'saved', id: 3 }, { loadCapture: async () => shot });
    await flush();
    expect(notes().value).toBe('typed before the fallback');
    expect(pickedChip().dataset.category).toBe('photography');
    key(notes(), 'Enter');
    await flush();
    expect(deps.upload.mock.calls[0]![0]).toMatchObject({ category: 'photography', note: 'typed before the fallback', captureId: 'snap-1' });
  });

  test('if the worker cannot keep the notes, the host is still asked to record', async () => {
    const videoInit: PanelInit = { kind: 'video', tabUrl: 'https://example.com/reel', pageTitle: 'Reel', videoChoice: { primary: 'choose', canRecord: true } };
    const deps = setup(videoInit, undefined, { media: async () => null, carry: async () => Promise.reject(new Error('worker gone')) });
    await flush();
    button('Record it')!.click();
    await flush();
    expect(deps.post).toHaveBeenCalledWith({ type: 'record-element' });
  });

  test('a recording capture previews as a looping clip', async () => {
    const clip = new Blob(['webm'], { type: 'video/webm' });
    setup({ kind: 'recording', tabUrl: 'https://example.com/a', pageTitle: 'A', captureId: 'rec-1', mime: 'video/webm' }, undefined, { loadCapture: async () => clip });
    await flush();
    const video = document.querySelector<HTMLVideoElement>('.preview video.media');
    expect(video?.loop).toBe(true);
    expect(video?.muted).toBe(true);
  });

  test('a capture that is no longer stored shows an error and cannot be saved', async () => {
    const deps = setup({ kind: 'snapshot', tabUrl: 'https://example.com/a', pageTitle: 'A', captureId: 'gone' }, undefined, { loadCapture: async () => null });
    await flush();
    expect(text()).toContain('no longer available');
    key(notes(), 'Enter');
    await flush();
    expect(deps.upload).not.toHaveBeenCalled();
  });

  test('Esc closes without saving and throws away stored media', async () => {
    const deps = setup(pageInit);
    notes().value = 'never mind';
    key(notes(), 'Escape');
    await flush();
    expect(deps.post).toHaveBeenCalledWith({ type: 'close' });
    expect(deps.upload).not.toHaveBeenCalled();

    document.body.innerHTML = '';
    const blob = new Blob(['png'], { type: 'image/png' });
    const withMedia = setup({ kind: 'image', tabUrl: 'https://example.com/a', pageTitle: 'A' }, undefined, { media: async () => blob });
    await flush();
    key(notes(), 'Escape');
    await flush();
    expect(withMedia.discard).toHaveBeenCalledWith('cap-1');
    expect(withMedia.post).toHaveBeenCalledWith({ type: 'close' });
    expect(withMedia.upload).not.toHaveBeenCalled();
  });
});

describe('panelController while saving and after', () => {
  test('Esc and × do nothing while an upload runs, and the result still shows', async () => {
    let finish!: (r: SaveResult) => void;
    const deps = setup(pageInit, undefined, { upload: vi.fn(() => new Promise<SaveResult>(r => (finish = r))) });
    notes().value = 'mid-upload';
    key(notes(), 'Enter');
    await flush();
    key(notes(), 'Escape');
    document.querySelector<HTMLButtonElement>('button.close')!.click();
    await flush();
    expect(deps.post).not.toHaveBeenCalledWith({ type: 'close' });

    finish({ kind: 'error', message: 'The server answered 500.', retryable: true });
    await flush();
    expect(text()).toContain('The server answered 500.');
    expect(notes().value).toBe('mid-upload');
    // Once the upload is over, Esc closes again.
    key(notes(), 'Escape');
    await flush();
    expect(deps.post).toHaveBeenCalledWith({ type: 'close' });
  });

  test('offers Retry only for a retryable error; Save stays for after a settings fix', async () => {
    const deps = setup(pageInit, { kind: 'error', message: 'Wrong token. Check the extension settings.', retryable: false });
    key(notes(), 'Enter');
    await flush();
    expect(text()).toContain('Wrong token.');
    expect(button('Retry')).toBeUndefined();
    const save = document.querySelector<HTMLButtonElement>('[data-action="save"]')!;
    expect(save.hidden).toBe(false);
    save.click();
    await flush();
    expect(deps.upload).toHaveBeenCalledTimes(2);
  });

  test('a failing Open is shown and keeps the saved panel open; failing to remember is harmless', async () => {
    vi.useFakeTimers();
    const deps = setup(pageInit, { kind: 'saved', id: 42 }, {
      remember: vi.fn(async () => {
        throw new Error('storage full');
      }),
      rememberVideoChoice: vi.fn(async () => {
        throw new Error('storage full');
      }),
      openRef: vi.fn(async () => {
        throw new Error('Set the server address and token in the extension settings to open refs.');
      }),
    });
    key(notes(), 'Enter');
    await vi.advanceTimersByTimeAsync(0);
    button('Open')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(text()).toContain('Set the server address and token');
    await vi.advanceTimersByTimeAsync(5000);
    expect(deps.post).not.toHaveBeenCalledWith({ type: 'close' });
  });
});

describe('bootPanel', () => {
  const NONCE = '0b7c7f0e-6c2a-4c55-9f0e-3a1d2b4c5d6e';
  const imageInit: PanelInit = { kind: 'image', tabUrl: 'https://example.com/a', pageTitle: 'A', fetchUrl: 'https://cdn.example.com/x.png' };

  function env(extra: Partial<BootEnv> = {}) {
    const fetchSpy = vi.fn(async () => null as Blob | null);
    const deps = vi.fn<BootEnv['deps']>((_init, channel) => ({
      upload: vi.fn(async () => ({ kind: 'saved', id: 1 }) as SaveResult),
      remember: vi.fn(),
      openRef: vi.fn(),
      post: channel.post,
      media: async () => (await channel.hostMedia) ?? fetchSpy(),
      store: vi.fn(async () => 'cap'),
    }));
    const requestInit = vi.fn<BootEnv['requestInit']>(async nonce => (nonce === NONCE ? imageInit : null));
    return { fetchSpy, deps, requestInit, value: { win: window, doc: document, nonce: NONCE, requestInit, deps, ...extra } as BootEnv };
  }

  /** A message as the page (the parent window) would post it. */
  const fromParent = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { data, source: window, origin: 'https://example.com' }));

  test('without a nonce, or with one the worker does not know, nothing mounts and nothing is fetched', async () => {
    const noNonce = env({ nonce: '' });
    const pending = bootPanel(noNonce.value);
    // A page that embeds panel.html posts its own init and media.
    fromParent({ type: 'init', init: imageInit });
    fromParent({ type: 'media', blob: new Blob(['x'], { type: 'image/png' }) });
    expect(await pending).toBeNull();
    expect(noNonce.requestInit).not.toHaveBeenCalled();
    expect(noNonce.deps).not.toHaveBeenCalled();
    expect(noNonce.fetchSpy).not.toHaveBeenCalled();
    expect(document.querySelector('textarea')).toBeNull();
    expect(text()).toContain('no save behind it');

    document.body.innerHTML = '';
    const unknown = env({ nonce: 'f'.repeat(36) });
    expect(await bootPanel(unknown.value)).toBeNull();
    expect(unknown.requestInit).toHaveBeenCalledWith('f'.repeat(36));
    expect(unknown.deps).not.toHaveBeenCalled();
    expect(unknown.fetchSpy).not.toHaveBeenCalled();
  });

  test('host media counts only with the nonce, and only after the worker verified the init', async () => {
    const e = env();
    const channel = await bootPanel(e.value);
    expect(channel).not.toBeNull();
    expect(e.requestInit).toHaveBeenCalledWith(NONCE);
    expect(e.deps.mock.calls[0]![0]).toEqual(imageInit);

    let got: Blob | null | undefined;
    void channel!.hostMedia.then(b => (got = b));
    const forged = new Blob(['forged'], { type: 'image/png' });
    fromParent({ type: 'media', blob: forged });
    fromParent({ type: 'media', nonce: 'wrong', blob: forged });
    await flush();
    expect(got).toBeUndefined();

    const real = new Blob(['real'], { type: 'image/png' });
    fromParent({ type: 'media', nonce: NONCE, blob: real });
    await flush();
    expect(got).toBe(real);
    expect(e.fetchSpy).not.toHaveBeenCalled();
  });
});

describe('answerOrStall', () => {
  const stalled = { kind: 'error', message: 'stalled', retryable: true } as const;

  test('an answer wins', async () => {
    vi.useFakeTimers();
    const watch = answerOrStall(Promise.resolve('answer' as string), UPLOAD_STALL_MS, 'stalled');
    expect(await watch.result).toBe('answer');
  });

  test('no answer and no progress for the stall period gives up with the stalled value', async () => {
    vi.useFakeTimers();
    let settled: unknown;
    const watch = answerOrStall(new Promise<typeof stalled>(() => {}), UPLOAD_STALL_MS, stalled);
    void watch.result.then(r => (settled = r));
    await vi.advanceTimersByTimeAsync(UPLOAD_STALL_MS - 1);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(stalled);
  });

  test('progress keeps a slow upload alive', async () => {
    vi.useFakeTimers();
    let settled: unknown;
    const watch = answerOrStall(new Promise<typeof stalled>(() => {}), UPLOAD_STALL_MS, stalled);
    void watch.result.then(r => (settled = r));
    await vi.advanceTimersByTimeAsync(UPLOAD_STALL_MS - 1000);
    watch.activity();
    await vi.advanceTimersByTimeAsync(UPLOAD_STALL_MS - 1000);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1000);
    expect(settled).toBe(stalled);
  });

  test('a stalled upload leaves the panel closable with the notes kept and Retry', async () => {
    vi.useFakeTimers();
    const deps = setup(pageInit, undefined, {
      upload: () => answerOrStall(new Promise<SaveResult>(() => {}), UPLOAD_STALL_MS, { kind: 'error', message: 'The uploader stopped answering. Try again.', retryable: true } as SaveResult).result,
    });
    notes().value = 'still here';
    key(notes(), 'Enter');
    await vi.advanceTimersByTimeAsync(UPLOAD_STALL_MS);
    expect(text()).toContain('The uploader stopped answering.');
    expect(notes().value).toBe('still here');
    expect(button('Retry')).toBeDefined();
    key(notes(), 'Escape');
    await vi.advanceTimersByTimeAsync(0);
    expect(deps.post).toHaveBeenCalledWith({ type: 'close' });
  });
});

describe('hostTargetOrigin', () => {
  test("posts to the tab's origin, or '*' when the page's origin is opaque", () => {
    expect(hostTargetOrigin('https://example.com/a?b', 'https://example.com')).toBe('https://example.com');
    expect(hostTargetOrigin('https://example.com/a', undefined)).toBe('https://example.com');
    // A CSP-sandboxed page has an opaque origin even though its URL is https.
    expect(hostTargetOrigin('https://example.com/sandboxed', 'null')).toBe('*');
    expect(hostTargetOrigin('data:text/html,hi', undefined)).toBe('*');
    expect(hostTargetOrigin('not a url', undefined)).toBe('*');
  });
});

describe('resolveMedia', () => {
  const png = new Blob(['p'], { type: 'image/png' });
  const svg = new Blob(['<svg/>'], { type: 'image/svg+xml' });
  const html = new Blob(['<html>'], { type: 'text/html' });
  const mp4 = new Blob(['v'], { type: 'video/mp4' });
  const playlist = new Blob(['#EXTM3U'], { type: 'application/vnd.apple.mpegurl' });

  function io(fetched: Blob | null = null, converted: Blob | null = png) {
    return { fetch: vi.fn(async () => fetched), toPng: vi.fn(async () => converted) };
  }

  test('keeps an accepted image the page fetched', async () => {
    const deps = io();
    expect(await resolveMedia({ kind: 'image', fromPage: png, url: 'https://x/a.png', convertToPng: false }, deps)).toBe(png);
    expect(deps.fetch).not.toHaveBeenCalled();
    expect(deps.toPng).not.toHaveBeenCalled();
  });

  test('converts other image formats, or when the plan asks, to PNG', async () => {
    const deps = io();
    expect(await resolveMedia({ kind: 'image', fromPage: svg, url: 'https://x/a.svg' }, deps)).toBe(png);
    expect(deps.toPng).toHaveBeenCalledWith(svg);
    const again = io();
    const webp = new Blob(['w'], { type: 'image/webp' });
    await resolveMedia({ kind: 'image', fromPage: webp, url: 'https://x/a.avif', convertToPng: true }, again);
    expect(again.toPng).toHaveBeenCalledWith(webp);
  });

  test('fetches under the extension when the page could not, and gives up with null', async () => {
    const deps = io(png);
    expect(await resolveMedia({ kind: 'image', fromPage: null, url: 'https://x/a.png' }, deps)).toBe(png);
    expect(deps.fetch).toHaveBeenCalledWith('https://x/a.png');
    // HTML (a login page) can't be decoded as an image.
    expect(await resolveMedia({ kind: 'image', fromPage: html, url: 'https://x/a.png' }, io(html, null))).toBeNull();
    expect(await resolveMedia({ kind: 'image', fromPage: null }, io())).toBeNull();
  });

  test("a video must be video/*: a playlist or HTML isn't a file", async () => {
    expect(await resolveMedia({ kind: 'video', fromPage: mp4, url: 'https://x/v.mp4' }, io())).toBe(mp4);
    expect(await resolveMedia({ kind: 'video', fromPage: playlist, url: 'https://x/v.m3u8' }, io(playlist))).toBeNull();
    expect(await resolveMedia({ kind: 'video', fromPage: null, url: 'https://x/v.mp4' }, io(mp4))).toBe(mp4);
  });
});

describe('TabSession', () => {
  test('lets one UI in at a time and refocuses it when busy', () => {
    const session = new TabSession();
    const refocusPanel = vi.fn();
    expect(session.state).toBe('idle');
    expect(session.begin('panel', refocusPanel)).toBe(true);
    expect(session.state).toBe('panel');
    expect(session.begin('selecting')).toBe(false);
    expect(session.begin('panel')).toBe(false);
    expect(refocusPanel).toHaveBeenCalledTimes(2);

    session.end();
    expect(session.state).toBe('idle');
    const refocusRecording = vi.fn();
    expect(session.begin('recording', refocusRecording)).toBe(true);
    expect(session.begin('panel')).toBe(false);
    expect(session.begin('recording')).toBe(false);
    expect(refocusRecording).toHaveBeenCalledTimes(2);
    expect(refocusPanel).toHaveBeenCalledTimes(2);
  });

  test('a second trigger while the panel is still opening is refused, even though no panel is on screen yet', () => {
    const session = new TabSession();
    let onScreen = false;
    expect(session.begin('panel', vi.fn())).toBe(true);
    // The first open is waiting on the worker: nothing is shown and nothing is marked shown.
    expect(session.begin('panel')).toBe(false);
    expect(session.begin('selecting')).toBe(false);
    expect(session.state).toBe('panel');

    onScreen = true;
    session.shown(() => onScreen);
    expect(session.begin('panel')).toBe(false);

    // The page removed the shown panel behind our back: the next trigger gets the tab.
    onScreen = false;
    expect(session.begin('panel')).toBe(true);
    expect(session.state).toBe('panel');
  });

  test('shown after the UI already closed changes nothing', () => {
    const session = new TabSession();
    session.begin('panel');
    session.end();
    session.shown(() => false);
    expect(session.begin('recording')).toBe(true);
    expect(session.begin('panel')).toBe(false);
  });
});
