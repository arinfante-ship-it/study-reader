export interface Job {
  id: string;
  text: string;
  voice: string;
  pauseMs: number;
}
export interface VoiceInfo {
  id: string;
  name: string;
  language: string;
  gender: string;
  grade?: string;
}
export type ToWorker = { type: 'load'; forceWasm: boolean } | { type: 'queue'; jobs: Job[] };
export type FromWorker =
  | { type: 'status'; device: 'webgpu' | 'wasm' }
  | { type: 'progress'; loaded: number; total: number }
  | { type: 'warming' }
  | { type: 'ready'; device: 'webgpu' | 'wasm'; voices: VoiceInfo[] }
  | { type: 'error'; message: string }
  | { type: 'audio'; id: string; wav: ArrayBuffer; duration: number; ms: number }
  | { type: 'dropped'; ids: string[] };
