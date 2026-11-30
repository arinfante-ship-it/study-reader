/// <reference lib="webworker" />
// Runs Kokoro in a Web Worker so the page never freezes.
import { KokoroTTS } from 'kokoro-js';
import { env } from '@huggingface/transformers';
import type { FromWorker, Job, ToWorker } from './tts-protocol';

const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const SR = 24000;

// CPU fallback: use most cores (needs cross-origin isolation, provided by coi-serviceworker).
if (self.crossOriginIsolated) env.backends.onnx.wasm!.numThreads = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));

let tts: KokoroTTS | null = null;
let pending: Job[] = [];
let busy = false;
let currentId: string | null = null;

const post = (m: FromWorker, transfer: Transferable[] = []) => (self as DedicatedWorkerGlobalScope).postMessage(m, transfer);

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if (m.type === 'load') load(m.forceWasm);
  else if (m.type === 'queue') {
    const jobs = m.jobs.filter((j) => j.id !== currentId); // already being generated
    const keep = new Set(jobs.map((j) => j.id));
    const dropped = pending.filter((j) => !keep.has(j.id)).map((j) => j.id);
    pending = jobs;
    if (dropped.length) post({ type: 'dropped', ids: dropped });
    pump();
  }
};

async function hasWebGPU(): Promise<boolean> {
  try {
    const gpu = (navigator as any).gpu;
    if (!gpu) return false;
    const adapter = await gpu.requestAdapter();
    if (!adapter) return false;
    // A software ("fallback") adapter is far slower than the CPU path, so skip it.
    const info = adapter.info || {};
    if (adapter.isFallbackAdapter || info.isFallbackAdapter || /swiftshader/i.test(`${info.vendor} ${info.architecture} ${info.description}`)) return false;
    return true;
  } catch {
    return false;
  }
}

async function load(forceWasm: boolean) {
  const files = new Map<string, { loaded: number; total: number }>();
  const progress_callback = (p: any) => {
    if (p.status === 'progress' && p.file && p.total) {
      files.set(p.file, { loaded: p.loaded, total: p.total });
      let loaded = 0;
      let total = 0;
      for (const f of files.values()) {
        loaded += f.loaded;
        total += f.total;
      }
      post({ type: 'progress', loaded, total });
    }
  };
  const attempts: { device: 'webgpu' | 'wasm'; dtype: 'fp32' | 'q8' }[] = [];
  if (!forceWasm && (await hasWebGPU())) attempts.push({ device: 'webgpu', dtype: 'fp32' });
  attempts.push({ device: 'wasm', dtype: 'q8' });

  let lastErr: unknown = null;
  for (const a of attempts) {
    try {
      post({ type: 'status', device: a.device });
      files.clear();
      tts = await KokoroTTS.from_pretrained(MODEL, { ...a, progress_callback });
      post({ type: 'warming' });
      await tts.generate('Ready.', { voice: 'af_heart' }); // compiles GPU shaders so the first real sentence is fast
      const voices = Object.entries(tts.voices)
        .filter(([, v]) => (v as any).language?.startsWith('en'))
        .map(([id, v]: [string, any]) => ({ id, name: v.name, language: v.language, gender: v.gender, grade: v.overallGrade }));
      post({ type: 'ready', device: a.device, voices });
      pump();
      return;
    } catch (err) {
      console.error('Kokoro load failed on', a.device, err);
      lastErr = err;
      tts = null;
    }
  }
  post({ type: 'error', message: String((lastErr as any)?.message || lastErr) });
}

async function pump() {
  if (busy || !tts) return;
  const job = pending.shift();
  if (!job) return;
  busy = true;
  currentId = job.id;
  try {
    const t0 = performance.now();
    const pcm = await synth(job);
    const wav = encodeWav(pcm);
    post({ type: 'audio', id: job.id, wav, duration: pcm.length / SR, ms: performance.now() - t0 }, [wav]);
  } catch (err) {
    console.error(err);
    const wav = encodeWav(new Float32Array(Math.round(SR * 0.15)));
    post({ type: 'audio', id: job.id, wav, duration: 0.15, ms: 0 }, [wav]);
  }
  busy = false;
  currentId = null;
  pump();
}

/** Split very long sentences at commas/semicolons so they stay within the model's input limit. */
function chunk(text: string, max = 280): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = Math.max(window.lastIndexOf(', '), window.lastIndexOf('; '), window.lastIndexOf(': '), window.lastIndexOf(' – '), window.lastIndexOf(' — '));
    if (cut < max * 0.4) cut = window.lastIndexOf(' ');
    if (cut <= 0) cut = max;
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) out.push(rest);
  return out;
}

async function synth(job: Job): Promise<Float32Array> {
  const parts: Float32Array[] = [];
  const pieces = chunk(job.text);
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i];
    if (!/[\p{L}\p{N}]/u.test(piece)) continue;
    const audio = await tts!.generate(piece, { voice: job.voice as any, speed: 1 });
    parts.push(trim(audio.audio as Float32Array, i < pieces.length - 1 ? 0.12 : 0));
  }
  const lead = Math.round(SR * 0.02);
  const tail = Math.round(SR * (job.pauseMs / 1000));
  const total = parts.reduce((n, p) => n + p.length, 0) + lead + tail;
  const out = new Float32Array(total);
  let o = lead;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Trim leading/trailing silence so the pause between sentences is consistent. */
function trim(a: Float32Array, extraTail: number): Float32Array {
  const win = 240; // 10 ms
  const thr = 0.008;
  const loud = (i: number) => {
    let m = 0;
    for (let j = i; j < Math.min(i + win, a.length); j++) m = Math.max(m, Math.abs(a[j]));
    return m > thr;
  };
  let s = 0;
  while (s < a.length && !loud(s)) s += win;
  let e = a.length;
  while (e > s && !loud(Math.max(0, e - win))) e -= win;
  s = Math.max(0, s - Math.round(SR * 0.03));
  e = Math.min(a.length, e + Math.round(SR * 0.06));
  if (e <= s) return new Float32Array(0);
  const body = a.subarray(s, e);
  const out = new Float32Array(body.length + Math.round(SR * extraTail));
  out.set(body);
  // Short fades avoid clicks at the cut points.
  const f = Math.min(120, body.length >> 1);
  for (let i = 0; i < f; i++) {
    out[i] *= i / f;
    out[body.length - 1 - i] *= i / f;
  }
  return out;
}

function encodeWav(pcm: Float32Array): ArrayBuffer {
  const buf = new ArrayBuffer(44 + pcm.length * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + pcm.length * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, SR, true);
  v.setUint32(28, SR * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) {
    const x = Math.max(-1, Math.min(1, pcm[i]));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return buf;
}
