import { beforeEach, describe, expect, test } from 'vitest';
import { trackContextTarget } from '../../extension/src/content/contextTarget.ts';

const rightClick = (el: Element) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true }));

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('trackContextTarget', () => {
  test('uses the right-clicked element when its source is the menu srcUrl, once', () => {
    document.body.innerHTML = '<img id="a" src="https://x.test/a.png"><img id="b" src="https://x.test/a.png">';
    const tracker = trackContextTarget(document);
    rightClick(document.querySelector('#b')!);
    expect(tracker.take('img', 'https://x.test/a.png')?.id).toBe('b');
    // Cleared after use: the next lookup goes by srcUrl, which finds the first match.
    expect(tracker.take('img', 'https://x.test/a.png')?.id).toBe('a');
  });

  test('ignores a stale target whose source differs (a right-click inside an iframe never reaches the top frame)', () => {
    document.body.innerHTML = '<img id="a" src="https://x.test/a.png"><video id="v" src="https://x.test/v.mp4"></video>';
    const tracker = trackContextTarget(document);
    rightClick(document.querySelector('#a')!);
    expect(tracker.take('img', 'https://embed.test/b.png')).toBeNull();

    rightClick(document.querySelector('#a')!);
    expect(tracker.take('video', 'https://x.test/v.mp4')?.id).toBe('v');
    expect(tracker.take('video', undefined)).toBeNull();
  });
});
