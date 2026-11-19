import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { getCategoryMemory, guessCategory, rememberCategory } from '../../extension/src/shared/categories.ts';
import { clampToViewport, cropRect } from '../../extension/src/shared/geometry.ts';
import { fileNameFor, planImageSave, planVideoSave } from '../../extension/src/shared/mediaPlan.ts';

describe('guessCategory', () => {
  test('an ordinary site is web', () => {
    expect(guessCategory('page', 'https://ex.com/', {})).toBe('web');
  });

  test('a recognised site sets the category', () => {
    expect(guessCategory('link', 'https://whatships.com/videos/1', {})).toBe('motion');
  });

  test('a recognised site beats what was remembered', () => {
    expect(guessCategory('page', 'https://youtube.com/watch?v=1', { page: 'graphic' })).toBe('videography');
  });

  test('an ordinary site uses the remembered category for that kind', () => {
    expect(guessCategory('page', 'https://ex.com/', { page: 'graphic' })).toBe('graphic');
    expect(guessCategory('link', 'https://ex.com/', { page: 'graphic' })).toBe('web');
  });

  test('other kinds fall back to their own default', () => {
    expect(guessCategory('image', undefined, {})).toBe('graphic');
    expect(guessCategory('video', undefined, {})).toBe('videography');
    expect(guessCategory('snapshot', undefined, {})).toBe('web');
    expect(guessCategory('recording', undefined, {})).toBe('motion');
  });

  test('other kinds prefer memory over the default', () => {
    expect(guessCategory('image', 'https://ex.com/', { image: 'photography' })).toBe('photography');
  });

  test('a missing or unparseable url does not throw', () => {
    expect(guessCategory('page', undefined, {})).toBe('web');
    expect(guessCategory('page', 'not a url', {})).toBe('web');
    expect(guessCategory('link', 'not a url', { link: 'app' })).toBe('app');
  });
});

describe('category memory', () => {
  let store: Record<string, unknown>;

  beforeEach(() => {
    store = {};
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: async (keys: string[]) => Object.fromEntries(keys.filter(k => k in store).map(k => [k, store[k]])),
          set: async (items: Record<string, unknown>) => {
            Object.assign(store, items);
          },
        },
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  test('starts empty', async () => {
    expect(await getCategoryMemory()).toEqual({});
  });

  test('remembers a category per kind, keeping the others', async () => {
    await rememberCategory('page', 'graphic');
    await rememberCategory('image', 'photography');
    await rememberCategory('page', 'app');
    expect(store.lastCategory).toEqual({ page: 'app', image: 'photography' });
    expect(await getCategoryMemory()).toEqual({ page: 'app', image: 'photography' });
  });
});

describe('cropRect', () => {
  test('scales CSS px to device px', () => {
    expect(cropRect({ x: 10, y: 20, width: 100, height: 50 }, 2, 4000, 3000)).toEqual({ x: 20, y: 40, width: 200, height: 100 });
  });

  test('page zoom 125% on a 2x screen is a dpr of 2.5', () => {
    expect(cropRect({ x: 10, y: 10, width: 10, height: 10 }, 2.5, 4000, 3000)).toEqual({ x: 25, y: 25, width: 25, height: 25 });
  });

  test('rounds each edge to whole pixels, so the crop covers the box edge to edge', () => {
    // Edges 1.25 → 1 and 2.5 → 3: the size follows the rounded edges, not the rounded size.
    expect(cropRect({ x: 1, y: 1, width: 1, height: 1 }, 1.25, 100, 100)).toEqual({ x: 1, y: 1, width: 2, height: 2 });
    expect(cropRect({ x: 10.4, y: 0, width: 10.4, height: 10 }, 1, 100, 100)).toEqual({ x: 10, y: 0, width: 11, height: 10 });
    // Edges 0.75 → 1 and 1.75 → 2 across; 0 → 0 and 2.5 → 3 down.
    expect(cropRect({ x: 0.3, y: 0, width: 0.4, height: 1 }, 2.5, 100, 100)).toEqual({ x: 1, y: 0, width: 1, height: 3 });
  });

  test('two boxes that share an edge share it in device px too', () => {
    const left = cropRect({ x: 0, y: 0, width: 10.3, height: 5 }, 2.5, 1000, 1000);
    const right = cropRect({ x: 10.3, y: 0, width: 10.3, height: 5 }, 2.5, 1000, 1000);
    expect(left.x + left.width).toBe(right.x);
  });

  test('a box spilling past the image edge is clamped', () => {
    expect(cropRect({ x: 90, y: 40, width: 50, height: 50 }, 2, 200, 100)).toEqual({ x: 180, y: 80, width: 20, height: 20 });
  });

  test('a box starting before the image is clamped and shrinks', () => {
    expect(cropRect({ x: -10, y: -5, width: 30, height: 30 }, 1, 100, 100)).toEqual({ x: 0, y: 0, width: 20, height: 25 });
  });

  test('a box wholly outside has no size, never a negative one', () => {
    const r = cropRect({ x: 500, y: 500, width: 30, height: 30 }, 1, 100, 100);
    expect(r.width).toBe(0);
    expect(r.height).toBe(0);
  });
});

describe('clampToViewport', () => {
  test('a negative x becomes 0 and the width shrinks', () => {
    expect(clampToViewport({ x: -20, y: 10, width: 100, height: 50 }, 800, 600)).toEqual({ x: 0, y: 10, width: 80, height: 50 });
  });

  test('a box past the right and bottom edges shrinks', () => {
    expect(clampToViewport({ x: 750, y: 580, width: 100, height: 100 }, 800, 600)).toEqual({ x: 750, y: 580, width: 50, height: 20 });
  });

  test('a box inside is unchanged', () => {
    expect(clampToViewport({ x: 10, y: 10, width: 100, height: 100 }, 800, 600)).toEqual({ x: 10, y: 10, width: 100, height: 100 });
  });
});

describe('planImageSave', () => {
  test('a png is fetched as it is', () => {
    expect(planImageSave({ currentSrc: 'https://ex.com/a.png', src: '' })).toEqual({ kind: 'fetch', url: 'https://ex.com/a.png', convertToPng: false });
  });

  test('currentSrc wins over src, so a srcset pick is used', () => {
    expect(planImageSave({ currentSrc: 'https://ex.com/a-2x.webp', src: 'https://ex.com/a.jpg' })).toEqual({
      kind: 'fetch',
      url: 'https://ex.com/a-2x.webp',
      convertToPng: false,
    });
  });

  test('src is used when there is no currentSrc', () => {
    expect(planImageSave({ currentSrc: '', src: 'https://ex.com/a.jpg' })).toMatchObject({ kind: 'fetch', url: 'https://ex.com/a.jpg' });
  });

  test('an extension is read from the path, not the query', () => {
    expect(planImageSave({ currentSrc: 'https://ex.com/a.jpeg?format=svg#x', src: '' })).toMatchObject({ convertToPng: false });
    expect(planImageSave({ currentSrc: 'https://ex.com/a.SVG?v=2', src: '' })).toMatchObject({ convertToPng: true });
  });

  test('svg, avif and an svg data url are converted to png', () => {
    expect(planImageSave({ currentSrc: 'https://ex.com/a.svg', src: '' })).toMatchObject({ kind: 'fetch', convertToPng: true });
    expect(planImageSave({ currentSrc: 'https://ex.com/a.avif', src: '' })).toMatchObject({ kind: 'fetch', convertToPng: true });
    expect(planImageSave({ currentSrc: 'https://ex.com/a.bmp', src: '' })).toMatchObject({ convertToPng: true });
    expect(planImageSave({ currentSrc: 'data:image/svg+xml;utf8,<svg/>', src: '' })).toMatchObject({ kind: 'fetch', convertToPng: true });
  });

  test('a data url in a supported format is not converted', () => {
    expect(planImageSave({ currentSrc: 'data:image/png;base64,AAAA', src: '' })).toMatchObject({ kind: 'fetch', convertToPng: false });
  });

  test('no extension means no conversion yet', () => {
    expect(planImageSave({ currentSrc: 'https://ex.com/image/123', src: '' })).toMatchObject({ convertToPng: false });
  });

  test('a blob url is fetched from the page', () => {
    expect(planImageSave({ currentSrc: 'blob:https://ex.com/abc', src: '' })).toEqual({
      kind: 'fetch',
      url: 'blob:https://ex.com/abc',
      convertToPng: false,
    });
  });

  test('no source at all means a snapshot of the element', () => {
    expect(planImageSave({ currentSrc: '', src: '' })).toEqual({ kind: 'snapshot-element' });
  });
});

describe('planVideoSave', () => {
  test('a file on an unknown site is saved as a file', () => {
    expect(planVideoSave({ currentSrc: 'https://ex.com/v.mp4' }, 'https://ex.com/')).toEqual({ primary: 'file', fileUrl: 'https://ex.com/v.mp4' });
  });

  test('a blob source on an unknown site asks the user, with no file url', () => {
    const plan = planVideoSave({ currentSrc: 'blob:https://ex.com/abc' }, 'https://ex.com/');
    expect(plan).toEqual({ primary: 'choose' });
    expect('fileUrl' in plan).toBe(false);
  });

  test('an empty source on an unknown site asks the user', () => {
    expect(planVideoSave({ currentSrc: '' }, 'https://ex.com/')).toEqual({ primary: 'choose' });
  });

  test('a known site defaults to the link and keeps the file url', () => {
    expect(planVideoSave({ currentSrc: 'https://cdn.dribbble.com/v.mp4' }, 'https://dribbble.com/shots/1')).toEqual({
      primary: 'link',
      fileUrl: 'https://cdn.dribbble.com/v.mp4',
    });
  });

  test('a known site honours a remembered preference for the file', () => {
    expect(planVideoSave({ currentSrc: 'https://cdn.dribbble.com/v.mp4' }, 'https://dribbble.com/shots/1', 'file')).toEqual({
      primary: 'file',
      fileUrl: 'https://cdn.dribbble.com/v.mp4',
    });
  });

  test('a known site with a blob source is the link only', () => {
    expect(planVideoSave({ currentSrc: 'blob:https://youtube.com/abc' }, 'https://youtube.com/watch?v=1', 'file')).toEqual({ primary: 'link' });
  });
});

describe('fileNameFor', () => {
  const now = new Date(2026, 10, 19, 14, 30, 5);

  test('a snapshot png', () => {
    expect(fileNameFor('snapshot', 'dribbble.com', 'image/png', now)).toBe('snapshot-dribbble.com-20261119-143005.png');
  });

  test('video extensions', () => {
    expect(fileNameFor('recording', 'ex.com', 'video/mp4', now)).toBe('recording-ex.com-20261119-143005.mp4');
    expect(fileNameFor('recording', 'ex.com', 'video/webm', now)).toBe('recording-ex.com-20261119-143005.webm');
    // A right-clicked .mov: the server takes .mov, and would refuse .bin.
    expect(fileNameFor('video', 'ex.com', 'video/quicktime', now)).toBe('video-ex.com-20261119-143005.mov');
  });

  test('mime parameters are ignored', () => {
    expect(fileNameFor('recording', 'ex.com', 'video/webm;codecs=vp9,opus', now)).toBe('recording-ex.com-20261119-143005.webm');
    expect(fileNameFor('recording', 'ex.com', 'video/mp4; codecs="avc1.42E01E, mp4a.40.2"', now)).toMatch(/\.mp4$/);
  });

  test('image extensions', () => {
    expect(fileNameFor('image', 'ex.com', 'image/jpeg', now)).toMatch(/\.jpg$/);
    expect(fileNameFor('image', 'ex.com', 'image/webp', now)).toMatch(/\.webp$/);
    expect(fileNameFor('image', 'ex.com', 'image/gif', now)).toMatch(/\.gif$/);
  });

  test('an unknown mime falls back to bin', () => {
    expect(fileNameFor('video', 'ex.com', 'application/octet-stream', now)).toMatch(/\.bin$/);
  });

  test('the host is lower-cased and made safe for a file name', () => {
    expect(fileNameFor('image', 'Ex Ample.COM:8080/x', 'image/png', now)).toBe('image-example.com8080x-20261119-143005.png');
  });

  test('pads single digits', () => {
    expect(fileNameFor('image', 'a.com', 'image/png', new Date(2026, 0, 2, 3, 4, 5))).toBe('image-a.com-20260102-030405.png');
  });
});
