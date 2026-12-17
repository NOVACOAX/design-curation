import { expect, test } from 'vitest';
import type { TagWindow } from '../../src/capture/soundMath.ts';
import {
  cutsOnHits, envelopeDb, findHits, findSilences, mergeTags, parseLoudness, soundPicture, spectral, speechRegions, tempoOf, tidyLines,
} from '../../src/capture/soundMath.ts';

const RATE = 16_000;

/** `seconds` of silence with a short decaying noise click at each time. */
function clicks(seconds: number, times: number[], level = 0.8): Float32Array {
  const out = new Float32Array(seconds * RATE);
  let seed = 1;
  for (const t of times) {
    for (let i = 0; i < RATE * 0.05; i++) {
      seed = (seed * 16807) % 2147483647;
      const at = Math.round(t * RATE) + i;
      if (at < out.length) out[at]! += level * Math.exp(-i / 160) * ((seed / 2147483647) * 2 - 1);
    }
  }
  return out;
}

const tone = (seconds: number, hz: number, level = 0.5): Float32Array =>
  Float32Array.from({ length: seconds * RATE }, (_, i) => level * Math.sin((2 * Math.PI * hz * i) / RATE));

test('envelopeDb gives the RMS level of each 10 ms', () => {
  const db = envelopeDb(tone(1, 440));
  expect(db.length).toBe(100);
  // A sine at 0.5 has an RMS of 0.354, which is -9 dB.
  expect(db[50]).toBeCloseTo(-9, 0);
  expect(envelopeDb(new Float32Array(1600))[0]).toBe(-100);
});

test('findSilences names quiet stretches of at least 0.3 s', () => {
  const pcm = tone(4, 440);
  pcm.fill(0, RATE * 1, RATE * 2);
  pcm.fill(0, RATE * 3, RATE * 3 + RATE * 0.1);
  expect(findSilences(envelopeDb(pcm))).toEqual([{ start: 1, end: 2 }]);
});

test('findHits finds clicks at their times, loudest kept when there are too many', () => {
  const times = [0.5, 1.7, 2.2, 3.9];
  const { onset } = spectral(clicks(5, times));
  const hits = findHits(onset);
  expect(hits.length).toBe(4);
  hits.forEach((hit, i) => expect(Math.abs(hit.t - times[i]!)).toBeLessThan(0.04));
  expect(findHits(onset, 2).length).toBe(2);
  expect(findHits(spectral(new Float32Array(RATE)).onset)).toEqual([]);
});

test('tempoOf reads a steady pulse and doubts an uneven one', () => {
  const at = (bpm: number) => clicks(16, Array.from({ length: Math.floor((16 * bpm) / 60) }, (_, i) => (i * 60) / bpm));
  for (const bpm of [80, 100, 120, 140]) {
    const tempo = tempoOf(spectral(at(bpm)).onset)!;
    expect(Math.abs(tempo.bpm - bpm)).toBeLessThanOrEqual(2);
    expect(tempo.confidence).toBeGreaterThan(0.5);
  }
  const uneven = tempoOf(spectral(clicks(16, [0.3, 1.9, 2.4, 5.1, 5.9, 8.8, 9.1, 12.7, 14.2])).onset);
  expect(uneven?.confidence ?? 0).toBeLessThan(0.4);
  expect(tempoOf(new Float32Array(100))).toBeNull();
});

test('spectral shares energy between low, mid and high', () => {
  expect(spectral(tone(2, 80)).balance.low).toBeGreaterThan(0.9);
  expect(spectral(tone(2, 1000)).balance.mid).toBeGreaterThan(0.9);
  expect(spectral(tone(2, 6000)).balance.high).toBeGreaterThan(0.9);
});

test('soundPicture puts high notes above low ones, at the time they sound', () => {
  const pcm = new Float32Array(RATE * 2);
  pcm.set(tone(1, 4000), 0);
  pcm.set(tone(1, 100, 0.25), RATE);
  const { peaks, cells } = soundPicture(pcm, 20, 40);
  const loudestRow = (c: number) => Array.from({ length: 40 }, (_, r) => cells[r * 20 + c]!).reduce((best, v, r, all) => (v > all[best]! ? r : best), 0);
  expect(loudestRow(5)).toBeLessThan(8);
  expect(loudestRow(15)).toBeGreaterThan(28);
  expect(peaks[5]).toBeCloseTo(0.5, 1);
  expect(peaks[15]).toBeCloseTo(0.25, 1);
});

test('cutsOnHits counts cuts near a hit and says what chance alone would give', () => {
  const hits = [{ t: 1, strength: 1 }, { t: 2, strength: 1 }, { t: 5, strength: 1 }];
  const sync = cutsOnHits([1.05, 2.5, 5], hits, 10)!;
  expect(sync).toMatchObject({ cuts: 3, on_hit: 2 });
  // Three windows of 160 ms in 10 s.
  expect(sync.chance).toBeCloseTo(0.05, 2);
  expect(cutsOnHits([], hits, 10)).toBeNull();
  // Every cut three frames early: none on the hit, yet all of them follow it.
  const beats = Array.from({ length: 8 }, (_, i) => ({ t: i + 1, strength: 1 }));
  expect(cutsOnHits(beats.map(b => b.t - 0.11), beats, 10)).toMatchObject({ on_hit: 0, lead_ms: 110, steady: 1 });
});

test('parseLoudness reads the ebur128 summary, not the running lines', () => {
  const log = `[Parsed_ebur128_0] t: 1.0 TARGET:-23 LUFS M: -20.1 S:-120.7 I: -70.0 LUFS LRA: 0.0 LU
[Parsed_ebur128_0] Summary:

  Integrated loudness:
    I:         -15.6 LUFS
    Threshold: -25.9 LUFS

  Loudness range:
    LRA:         8.4 LU

  True peak:
    Peak:        0.3 dBFS`;
  expect(parseLoudness(log)).toEqual({ integrated_lufs: -15.6, range_lu: 8.4, true_peak_db: 0.3 });
  expect(parseLoudness('nothing here')).toBeNull();
  expect(parseLoudness(log.replace('-15.6 LUFS', '-70.0 LUFS').replace('0.3 dBFS', '-inf dBFS'))).toBeNull();
});

test('mergeTags joins windows that sound alike and keeps the strongest label scores', () => {
  const windows: TagWindow[] = [
    { start: 0, end: 4, scores: { Music: 0.7, Speech: 0.05, 'Drum machine': 0.2 } },
    { start: 4, end: 8, scores: { Music: 0.6, Guitar: 0.1, 'Drum machine': 0.3 } },
    { start: 8, end: 12, scores: { Music: 0.4, Speech: 0.9, 'Inside, small room': 0.5 } },
    { start: 12, end: 14, scores: { Whoosh: 0.5 } },
    { start: 14, end: 16, scores: { Silence: 0.9 } },
  ];
  const sections = mergeTags(windows, () => -20);
  expect(sections.map(s => [s.start, s.end, s.kind])).toEqual([
    [0, 8, 'music'], [8, 12, 'speech + music'], [12, 14, 'effects'], [14, 16, 'quiet'],
  ]);
  expect(mergeTags(windows, () => -20, 4).length).toBe(5);
  expect(sections[0]!.labels).toEqual([{ label: 'Drum machine', score: 0.3 }, { label: 'Guitar', score: 0.1 }]);
  // Generic labels say nothing a kind doesn't already say.
  expect(sections[1]!.labels).toEqual([]);
});

test('speechRegions joins nearby speech, pads it and splits long stretches at the quietest point', () => {
  const win = (start: number, end: number, Speech: number) => ({ start, end, scores: { Speech } });
  const db = new Float32Array(40_000).fill(-20);
  db.fill(-60, 11_000, 11_010);
  expect(speechRegions([win(0, 4, 0.9), win(4, 8, 0.8), win(20, 24, 0.9), win(24, 28, 0.01), win(40, 44, 0.2)], db, 50)).toEqual([
    { start: 0, end: 8.5 }, { start: 19.5, end: 24.5 },
  ]);
  const long = speechRegions([win(0, 200, 0.9)], db, 200);
  expect(long.length).toBe(2);
  expect(long[0]!.end).toBeCloseTo(110, 0);
  expect(long[1]).toEqual({ start: long[0]!.end, end: 200 });
});

test('tidyLines drops music notes, empty lines and the repeats a model makes up', () => {
  const line = (start: number, text: string) => ({ start, end: start + 1, text });
  expect(tidyLines([
    line(0, ' Hello there. '), line(1, '♪♪'), line(2, '[Music]'), line(3, ''), line(4, 'Thank you.'), line(5, 'Thank you.'), line(6, 'Thank you.'), line(7, '(upbeat music)'),
  ]).map(l => l.text)).toEqual(['Hello there.', 'Thank you.']);
});

test('tidyLines shortens laughter and loops, and keeps ordinary repeats', () => {
  const tidy = (text: string) => tidyLines([{ start: 0, end: 1, text }])[0]!.text;
  expect(tidy(`no. ${'Ha '.repeat(80)}ha`)).toBe('no. Ha Ha …');
  expect(tidy(`You showed me, ${'oh no, '.repeat(30)}oh no`)).toBe('You showed me, oh no, oh no, …');
  expect(tidy('It is very, very, very nice, and so so good.')).toBe('It is very, very, very nice, and so so good.');
});
