import { expect, test } from 'vitest';
import { shotStats, shotsMarkdown } from '../../src/core/shots.ts';
import { clock, soundMarkdown, transcriptPieces } from '../../src/core/sound.ts';
import type { SoundReport } from '../../src/core/sound.ts';

const report = (over: Partial<SoundReport> = {}): SoundReport => ({
  version: 1, measured: '2026-12-17T00:00:00.000Z', duration: 30, audible: true, listening: 'done',
  loudness: { integrated_lufs: -15.6, range_lu: 8.4, true_peak_db: 0.3 },
  levels: { median_db: -20, quiet_db: -40, loud_db: -12 },
  balance: { low: 0.3, mid: 0.6, high: 0.1 },
  silences: [{ start: 61.25, end: 63.65 }],
  hits: [{ t: 1, strength: 1 }],
  sync: { cuts: 8, on_hit: 1, chance: 0.22, lead_ms: 110, steady: 1 },
  sections: [{ start: 0, end: 8, kind: 'music', level_db: -18, labels: [{ label: 'Drum machine', score: 0.3 }], tempo: { bpm: 120, confidence: 0.8 } }],
  speech: { language: 'en', words: 20, share: 0.5, wpm: 180, level_db: -20, gap_db: -28, lines: [{ start: 0, end: 2, text: 'Hello there.' }, { start: 65, end: 67, text: 'And then.' }] },
  ...over,
});

test('clock rounds to tenths without reaching 60 seconds', () => {
  expect([0, 9.96, 59.99, 61.25, 725.04].map(clock)).toEqual(['0:00.0', '0:10.0', '1:00.0', '1:01.3', '12:05.0']);
});

test('soundMarkdown gives exact figures, marks guesses, and keeps the words out', () => {
  const md = soundMarkdown(report());
  expect(md).toContain('-15.6 LUFS, range 8.4 LU');
  expect(md).toContain('1:01.3 to 1:03.7');
  expect(md).toContain('100% keep the same distance to the nearest one, 110 ms before it');
  expect(md).toContain('180 words a minute while talking, 50% of the runtime; speech median -20 dB RMS, -28 dB between lines');
  expect(md).toContain('| 0:00.0 to 0:08.0 | music | -18 dB | 120 BPM (0.8) | Drum machine 0.3 |');
  expect(md).toContain('write them as estimated');
  expect(md).not.toContain('Hello there');
  expect(soundMarkdown(report({ sync: { cuts: 8, on_hit: 3, chance: 0.3, lead_ms: 110, steady: 0.4 } }))).not.toContain('keep the same distance');
  expect(soundMarkdown(report({ speech: null }))).toContain('Speech: none heard');
  // Not listened to is not the same as nobody speaking.
  expect(soundMarkdown(report({ speech: undefined, listening: 'none', note: 'Turned off.' }))).not.toContain('Speech');
  expect(soundMarkdown(report({ audible: false }))).toMatch(/^No sound/);
});

test('transcriptPieces splits between lines', () => {
  expect(transcriptPieces(report())).toEqual(['0:00.0 Hello there.\n1:05.0 And then.']);
  expect(transcriptPieces(report(), 25)).toEqual(['0:00.0 Hello there.', '1:05.0 And then.']);
  expect(transcriptPieces(report({ speech: null }))).toEqual([]);
});

test('shotStats covers the whole runtime', () => {
  expect(shotStats([1, 3, 10], 20)).toEqual({
    shots: 4, average: 5, median: 4.5, longest: { start: 10, length: 10 },
    mix: [['under 1s', 0], ['1 to 2s', 0.25], ['2 to 4s', 0.25], ['4 to 8s', 0.25], ['over 8s', 0.25]].map(([label, share]) => ({ label, share })),
    quarters: [3.33, null, 10, null],
  });
  expect(shotStats([], 5)).toMatchObject({ shots: 1, average: 5, median: 5 });
  expect(shotStats([], 0)).toBeNull();
  expect(shotsMarkdown([1, 3, 10], 20)).toContain('4 shots: average 5s, median 4.5s, longest 10s at 0:10.0');
});
