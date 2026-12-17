// The listening models: what a soundtrack holds (AudioSet tags) and what is said in it (Whisper).
// Both run on this machine, inside the sound worker process only. `@huggingface/transformers` is an
// optional dependency, and the models (about 250 MB) download on first use to `modelsDir()`.
import type { AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import { modelsDir } from '../core/config.ts';
import type { Span, SpokenLine } from '../core/sound.ts';
import { SAMPLE_RATE, tidyLines } from './soundMath.ts';
import type { TagWindow } from './soundMath.ts';

const TAGGER = 'Xenova/ast-finetuned-audioset-10-10-0.4593';
const WHISPER = 'onnx-community/whisper-base';
const KEEP_LABELS = 12;
/** Whisper hears 30 s at a time. */
const WHISPER_SECONDS = 30;
const MAX_LANGUAGE_PROBES = 3;

const load = async () => {
  const lib = await import('@huggingface/transformers');
  lib.env.cacheDir = modelsDir();
  lib.env.allowLocalModels = false;
  return lib;
};

const clip = (pcm: Float32Array, { start, end }: Span): Float32Array =>
  pcm.subarray(Math.round(start * SAMPLE_RATE), Math.round(end * SAMPLE_RATE));

/** Short videos are heard in fine steps, long ones in whole windows, so the work stays bounded. */
export function tagWindows(duration: number): Span[] {
  const [length, hop] = duration <= 120 ? [4, 2] : duration <= 2400 ? [10, 10] : [10, 20];
  const out: Span[] = [];
  for (let start = 0; start === 0 || start + 1 <= duration; start += hop) {
    out.push({ start, end: Math.min(duration, start + length) });
    if (start + length >= duration) break;
  }
  return out;
}

/** Scores every AudioSet label in each window on its own, so music under a voice still shows. Stops at `deadline`. */
export async function tagSound(pcm: Float32Array, duration: number, deadline: number): Promise<{ windows: TagWindow[]; complete: boolean }> {
  const { AutoFeatureExtractor, AutoModelForAudioClassification } = await load();
  const [extractor, model] = await Promise.all([
    AutoFeatureExtractor.from_pretrained(TAGGER),
    AutoModelForAudioClassification.from_pretrained(TAGGER, { dtype: 'q8' }),
  ]);
  const names = (model.config as unknown as { id2label: Record<string, string> }).id2label;
  const spans = tagWindows(duration);
  const windows: TagWindow[] = [];
  try {
    for (const [i, span] of spans.entries()) {
      if (Date.now() > deadline) break;
      const { logits } = await model(await extractor(clip(pcm, span))) as { logits: { data: Float32Array } };
      const scores = Array.from(logits.data, (v, id) => [names[id]!, 1 / (1 + Math.exp(-v))] as const)
        .sort((a, b) => b[1] - a[1]).slice(0, KEEP_LABELS);
      // Overlapping windows are trimmed to their own step, so the sections that follow don't overlap.
      windows.push({ start: span.start, end: spans[i + 1] ? Math.min(span.end, spans[i + 1]!.start) : span.end, scores: Object.fromEntries(scores) });
    }
  } finally {
    await model.dispose();
  }
  return { windows, complete: windows.length === spans.length };
}

/** The language Whisper hears at the start of a clip, as its code (`en`, `sw`). */
async function languageOf(whisper: AutomaticSpeechRecognitionPipeline, Tensor: typeof import('@huggingface/transformers').Tensor, pcm: Float32Array): Promise<string> {
  const config = whisper.model.generation_config as unknown as { lang_to_id: Record<string, number>; decoder_start_token_id: number };
  const inputs = await whisper.processor(pcm) as Record<string, unknown>;
  const start = new Tensor('int64', [BigInt(config.decoder_start_token_id)], [1, 1]);
  const { logits } = await whisper.model({ ...inputs, decoder_input_ids: start }) as { logits: { data: Float32Array } };
  let best = ['en', -Infinity] as [string, number];
  for (const [token, id] of Object.entries(config.lang_to_id)) {
    const score = Number(logits.data[id]);
    if (score > best[1]) best = [token.replace(/[<|>]/g, ''), score];
  }
  return best[0];
}

/** Writes down what is said in each region, with times. Stops at `deadline`. */
export async function transcribe(
  pcm: Float32Array, regions: Span[], deadline: number,
): Promise<{ language: string; lines: SpokenLine[]; complete: boolean }> {
  const { pipeline, Tensor } = await load();
  const whisper = await pipeline('automatic-speech-recognition', WHISPER, { dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' } });
  const lines: SpokenLine[] = [];
  let done = 0;
  try {
    // The longest regions are the surest speech; the language most of them agree on is used throughout.
    const probes = [...regions].sort((a, b) => (b.end - b.start) - (a.end - a.start)).slice(0, MAX_LANGUAGE_PROBES);
    const votes = new Map<string, number>();
    for (const { start, end } of probes) {
      const heard = await languageOf(whisper, Tensor, clip(pcm, { start, end: Math.min(end, start + WHISPER_SECONDS) }));
      votes.set(heard, (votes.get(heard) ?? 0) + 1);
    }
    const language = [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'en';

    for (const region of regions) {
      if (Date.now() > deadline) break;
      const { chunks = [] } = await whisper(clip(pcm, region), {
        language, task: 'transcribe', return_timestamps: true, chunk_length_s: WHISPER_SECONDS, stride_length_s: 5,
      }) as { chunks?: { text: string; timestamp: [number, number | null] }[] };
      for (const { text, timestamp: [from, to] } of chunks) {
        const start = Math.min(region.end, region.start + from);
        lines.push({ text, start, end: Math.max(start, Math.min(region.end, region.start + (to ?? region.end - region.start))) });
      }
      done++;
    }
    return { language, lines: tidyLines(lines), complete: done === regions.length };
  } finally {
    await whisper.dispose();
  }
}
