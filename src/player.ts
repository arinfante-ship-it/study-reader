// Playback controller: asks the worker for audio a few sentences ahead and plays them back to back.
import type { FromWorker, Job, VoiceInfo } from './tts-protocol';
import type { Sentence, Paragraph } from './text';
import { fixPronunciation } from './pronounce';

export const AHEAD = 3; // sentences kept generated ahead of the one playing
const SAMPLE = 'Hello! This is how I will sound when reading your textbook aloud.';

export type EngineState =
  | { kind: 'idle' }
  | { kind: 'downloading'; device: 'webgpu' | 'wasm'; loaded: number; total: number }
  | { kind: 'warming'; device: 'webgpu' | 'wasm' }
  | { kind: 'ready'; device: 'webgpu' | 'wasm' }
  | { kind: 'fallback'; reason: string };

interface Clip {
  url: string;
  audio: HTMLAudioElement;
  duration: number;
}

export class Player {
  sentences: Sentence[] = [];
  paragraphs: Paragraph[] = [];
  index = 0;
  playing = false;
  buffering = false;
  voice = 'af_heart';
  rate = 1;
  volume = 1;
  pron = true;
  engine: EngineState = { kind: 'idle' };
  voices: VoiceInfo[] = [];

  onIndex: (i: number) => void = () => {};
  onChange: () => void = () => {};
  onEngine: () => void = () => {};

  /** Stats for the self-test: time between one clip ending and the next starting. */
  stats = { handoffs: [] as number[], underruns: 0, genMs: [] as number[] };

  private worker: Worker | null = null;
  private epoch = 0;
  private clips = new Map<string, Clip>();
  private waiters = new Map<string, (c: Clip | null) => void>();
  private current: HTMLAudioElement | null = null;
  private previewAudio: HTMLAudioElement | null = null;
  private previewKey: string | null = null;
  private previewCount = 0;
  private token = 0;
  private lastEnd = 0;
  private browserVoices: SpeechSynthesisVoice[] = [];

  // ---------- engine ----------

  ensureEngine(forceWasm = false) {
    if (this.worker || this.engine.kind === 'fallback') return;
    this.worker = new Worker(new URL('./tts.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent<FromWorker>) => this.onWorker(e.data);
    this.worker.onerror = (e) => this.useFallback('The voice engine crashed (' + (e.message || 'unknown error') + ').');
    this.worker.postMessage({ type: 'load', forceWasm });
  }

  private setEngine(s: EngineState) {
    this.engine = s;
    this.onEngine();
  }

  private onWorker(m: FromWorker) {
    switch (m.type) {
      case 'status':
        this.setEngine({ kind: 'downloading', device: m.device, loaded: 0, total: 0 });
        break;
      case 'progress':
        if (this.engine.kind === 'downloading') this.setEngine({ ...this.engine, loaded: m.loaded, total: m.total });
        break;
      case 'warming':
        this.setEngine({ kind: 'warming', device: this.engine.kind === 'downloading' ? this.engine.device : 'wasm' });
        break;
      case 'ready':
        this.voices = m.voices;
        if (!this.voices.some((v) => v.id === this.voice)) this.voice = 'af_heart';
        this.setEngine({ kind: 'ready', device: m.device });
        this.sync();
        break;
      case 'error':
        this.useFallback(m.message);
        break;
      case 'dropped':
        for (const id of m.ids) this.resolveWaiter(id, null);
        break;
      case 'audio':
        this.onAudio(m.id, m.wav, m.duration, m.ms);
        break;
    }
  }

  private preferredVoice = '';

  /** Try loading the natural voice again (e.g. after a failed download). */
  retryEngine() {
    if (this.engine.kind !== 'fallback') return;
    const wasPlaying = this.playing;
    this.pause();
    speechSynthesis.cancel();
    if (this.preferredVoice) this.voice = this.preferredVoice;
    this.voices = [];
    this.setEngine({ kind: 'idle' });
    this.ensureEngine();
    if (wasPlaying) this.play();
  }

  private useFallback(reason: string) {
    if (this.engine.kind !== 'fallback') this.preferredVoice = this.voice;
    this.worker?.terminate();
    this.worker = null;
    if (!('speechSynthesis' in window)) {
      this.setEngine({ kind: 'fallback', reason: reason + ' Your browser has no built-in voice either.' });
      return;
    }
    const load = () => {
      this.browserVoices = speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith('en'));
      this.voices = this.browserVoices.map((v) => ({ id: v.voiceURI, name: v.name, language: v.lang, gender: '' }));
      const def = this.browserVoices.find((v) => v.default) || this.browserVoices[0];
      if (!this.voices.some((v) => v.id === this.voice)) this.voice = def?.voiceURI || '';
      this.onEngine();
    };
    speechSynthesis.addEventListener('voiceschanged', load);
    this.setEngine({ kind: 'fallback', reason });
    load();
    for (const w of this.waiters.values()) w(null);
    this.waiters.clear();
    if (this.playing) this.start(this.index);
  }

  get usingBrowserVoice() {
    return this.engine.kind === 'fallback';
  }

  // ---------- document ----------

  load(sentences: Sentence[], paragraphs: Paragraph[], index: number) {
    this.stopAll();
    this.sentences = sentences;
    this.paragraphs = paragraphs;
    this.epoch++;
    this.dropClips(() => true);
    this.index = Math.max(0, Math.min(index, sentences.length - 1));
    this.playing = false;
    this.onIndex(this.index);
    this.onChange();
    this.sync();
  }

  /** Replace the sentence list (cleaning toggle) or pronunciation setting, keeping the place. */
  reload(sentences: Sentence[], paragraphs: Paragraph[], index: number) {
    const wasPlaying = this.playing;
    this.load(sentences, paragraphs, index);
    if (wasPlaying) this.play();
  }

  setPronunciation(on: boolean) {
    if (on === this.pron) return;
    this.pron = on;
    this.epoch++;
    this.restartCurrent();
  }

  // ---------- transport ----------

  play() {
    if (!this.sentences.length) return;
    this.ensureEngine();
    this.stopPreview();
    this.playing = true;
    if (this.current && !this.usingBrowserVoice && this.current.currentTime > 0 && !this.current.ended) {
      this.applyAudioSettings(this.current);
      this.current.play().catch(() => {});
      this.onChange();
    } else {
      this.start(this.index);
    }
  }

  pause() {
    this.playing = false;
    if (this.usingBrowserVoice) {
      this.token++;
      speechSynthesis.cancel();
    } else if (this.current) {
      this.current.pause();
    } else {
      this.token++; // cancel a start that is still waiting for audio
    }
    this.buffering = false;
    this.onChange();
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  seek(i: number) {
    i = Math.max(0, Math.min(i, this.sentences.length - 1));
    if (this.playing) this.start(i);
    else {
      this.token++;
      this.releaseCurrent();
      this.index = i;
      this.onIndex(i);
      this.sync();
    }
  }

  next() {
    this.seek(this.index + 1);
  }
  prev() {
    this.seek(this.index - 1);
  }

  pageOf(i: number) {
    return this.sentences[i]?.page ?? 1;
  }
  firstOfPage(page: number, dir: 1 | -1 = 1): number {
    const s = this.sentences;
    if (dir === 1) {
      const i = s.findIndex((x) => x.page >= page);
      return i === -1 ? s.length - 1 : i;
    }
    // Last page at or before `page` that has text, then its first sentence.
    let i = s.length - 1;
    while (i > 0 && s[i].page > page) i--;
    const p = s[i].page;
    while (i > 0 && s[i - 1].page === p) i--;
    return i;
  }
  nextPage() {
    this.seek(this.firstOfPage(this.pageOf(this.index) + 1, 1));
  }
  prevPage() {
    this.seek(this.firstOfPage(this.pageOf(this.index) - 1, -1));
  }

  setRate(r: number) {
    this.rate = r;
    if (this.current) this.applyAudioSettings(this.current);
    if (this.previewAudio) this.applyAudioSettings(this.previewAudio);
    if (this.usingBrowserVoice && this.playing) this.start(this.index);
  }

  setVolume(v: number) {
    this.volume = v;
    if (this.current) this.current.volume = v;
    if (this.previewAudio) this.previewAudio.volume = v;
    if (this.usingBrowserVoice && this.playing) this.start(this.index);
  }

  setVoice(v: string) {
    if (v === this.voice) return;
    this.voice = v;
    this.restartCurrent();
  }

  private restartCurrent() {
    if (this.playing) this.start(this.index);
    else {
      this.releaseCurrent();
      this.sync();
    }
  }

  // ---------- preview ----------

  preview() {
    if (this.playing) this.pause();
    this.stopPreview();
    if (this.usingBrowserVoice) {
      const u = this.utterance(SAMPLE);
      speechSynthesis.speak(u);
      return;
    }
    this.ensureEngine();
    const key = `preview|${this.voice}|${++this.previewCount}`;
    this.previewKey = key;
    this.onChange();
    this.waitFor(key).then((clip) => {
      if (!clip || this.previewKey !== key) return;
      this.previewAudio = clip.audio;
      this.applyAudioSettings(clip.audio);
      clip.audio.onended = () => this.stopPreview();
      clip.audio.play().catch(() => {});
    });
    this.sync();
  }

  get previewing() {
    return this.previewKey !== null;
  }

  stopPreview() {
    if (this.previewAudio) this.previewAudio.pause();
    if (this.previewKey) {
      const c = this.clips.get(this.previewKey);
      if (c) URL.revokeObjectURL(c.url);
      this.clips.delete(this.previewKey);
    }
    if (this.usingBrowserVoice && !this.playing) speechSynthesis.cancel();
    this.previewAudio = null;
    const had = this.previewKey !== null;
    this.previewKey = null;
    if (had) {
      this.sync();
      this.onChange();
    }
  }

  // ---------- internals ----------

  private key(i: number) {
    return `${this.epoch}|${this.voice}|${i}`;
  }

  private textFor(i: number) {
    const t = this.sentences[i].text;
    return this.pron ? fixPronunciation(t) : t;
  }

  private pauseFor(i: number) {
    const p = this.paragraphs[this.sentences[i].para];
    if (!p) return 250;
    if (p.heading) return 650;
    return p.last === i ? 550 : 250;
  }

  /** Tell the worker exactly which clips we want next, most urgent first. */
  private sync() {
    if (!this.worker || this.usingBrowserVoice) return;
    const jobs: Job[] = [];
    if (this.previewKey && !this.clips.has(this.previewKey)) {
      jobs.push({ id: this.previewKey, text: SAMPLE, voice: this.voice, pauseMs: 100 });
    }
    for (let i = this.index; i < Math.min(this.sentences.length, this.index + AHEAD + 1); i++) {
      const k = this.key(i);
      if (!this.clips.has(k)) jobs.push({ id: k, text: this.textFor(i), voice: this.voice, pauseMs: this.pauseFor(i) });
    }
    this.worker.postMessage({ type: 'queue', jobs });
    // Forget clips we no longer need.
    const lo = this.index - 1;
    const hi = this.index + AHEAD + 3;
    this.dropClips((k) => {
      if (k.startsWith('preview|')) return k !== this.previewKey;
      const [ep, voice, idx] = k.split('|');
      const n = +idx;
      return +ep !== this.epoch || voice !== this.voice || n < lo || n > hi;
    });
  }

  private dropClips(test: (k: string) => boolean) {
    for (const [k, c] of this.clips) {
      if (c.audio === this.current) continue;
      if (test(k)) {
        c.audio.removeAttribute('src');
        c.audio.load();
        URL.revokeObjectURL(c.url);
        this.clips.delete(k);
      }
    }
  }

  private onAudio(id: string, wav: ArrayBuffer, duration: number, ms: number) {
    if (ms) this.stats.genMs.push(ms);
    const url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
    const audio = new Audio();
    audio.preload = 'auto';
    audio.src = url;
    audio.load();
    const clip = { url, audio, duration };
    this.clips.set(id, clip);
    this.resolveWaiter(id, clip);
    this.sync();
  }

  private resolveWaiter(id: string, clip: Clip | null) {
    const w = this.waiters.get(id);
    if (w) {
      this.waiters.delete(id);
      w(clip);
    }
  }

  private waitFor(key: string): Promise<Clip | null> {
    const have = this.clips.get(key);
    if (have) return Promise.resolve(have);
    return new Promise((resolve) => {
      const prev = this.waiters.get(key);
      this.waiters.set(key, (c) => {
        prev?.(c);
        resolve(c);
      });
    });
  }

  private applyAudioSettings(a: HTMLAudioElement) {
    a.preservesPitch = true;
    a.defaultPlaybackRate = this.rate;
    a.playbackRate = this.rate;
    a.volume = this.volume;
  }

  private releaseCurrent() {
    if (this.current) {
      this.current.onended = null;
      this.current.pause();
      this.current.currentTime = 0;
    }
    this.current = null;
  }

  private stopAll() {
    this.token++;
    this.releaseCurrent();
    this.stopPreview();
    if (this.usingBrowserVoice) speechSynthesis.cancel();
  }

  private utterance(text: string) {
    const u = new SpeechSynthesisUtterance(text);
    const v = this.browserVoices.find((x) => x.voiceURI === this.voice);
    if (v) u.voice = v;
    u.lang = v?.lang || 'en-US';
    u.rate = this.rate;
    u.volume = this.volume;
    return u;
  }

  private async start(i: number) {
    const tok = ++this.token;
    this.releaseCurrent();
    if (i >= this.sentences.length) {
      this.playing = false;
      this.buffering = false;
      this.onChange();
      return;
    }
    this.index = i;
    this.onIndex(i);

    if (this.usingBrowserVoice) {
      speechSynthesis.cancel();
      const u = this.utterance(this.textFor(i));
      u.onend = () => {
        if (tok === this.token && this.playing) this.start(i + 1);
      };
      speechSynthesis.speak(u);
      this.buffering = false;
      this.onChange();
      return;
    }

    this.ensureEngine();
    const key = this.key(i);
    const ready = this.clips.has(key);
    if (!ready) {
      this.buffering = true;
      if (this.lastEnd) this.stats.underruns++;
    }
    this.onChange();
    this.sync();
    const clip = await this.waitFor(key);
    if (tok !== this.token || !this.playing) return;
    if (!clip) {
      // Request was dropped (e.g. voice changed); try again for the current state.
      this.start(this.index);
      return;
    }
    this.buffering = false;
    const a = clip.audio;
    this.current = a;
    this.applyAudioSettings(a);
    a.currentTime = 0;
    a.onended = () => {
      if (tok !== this.token) return;
      this.lastEnd = performance.now();
      this.start(i + 1);
    };
    a.onplaying = () => {
      if (this.lastEnd && ready) this.stats.handoffs.push(performance.now() - this.lastEnd);
      this.lastEnd = 0;
      a.onplaying = null;
    };
    this.onChange();
    try {
      await a.play();
    } catch (err) {
      console.warn('play() failed', err);
      if (tok === this.token) {
        this.playing = false;
        this.onChange();
      }
    }
  }
}
