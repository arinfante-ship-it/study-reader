// Tiny IndexedDB wrapper. Stores extracted text (never the PDF), reading position and settings.
import type { RawPage } from './text';

export interface DocMeta {
  id: string;
  title: string;
  updatedAt: number;
  position: number; // sentence index
  total: number; // sentence count
}
export interface DocBody {
  id: string;
  pages: RawPage[];
}

let dbp: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('study-reader', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('meta', { keyPath: 'id' });
      db.createObjectStore('body', { keyPath: 'id' });
      db.createObjectStore('settings');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

async function tx<T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    const req = fn(t);
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export async function listDocs(): Promise<DocMeta[]> {
  const all = (await tx<DocMeta[]>(['meta'], 'readonly', (t) => t.objectStore('meta').getAll())) || [];
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export const getMeta = (id: string) => tx<DocMeta>(['meta'], 'readonly', (t) => t.objectStore('meta').get(id));
export const getBody = (id: string) => tx<DocBody>(['body'], 'readonly', (t) => t.objectStore('body').get(id));

export function saveDoc(meta: DocMeta, body: DocBody) {
  return tx(['meta', 'body'], 'readwrite', (t) => {
    t.objectStore('meta').put(meta);
    t.objectStore('body').put(body);
  });
}

export function saveMeta(meta: DocMeta) {
  return tx(['meta'], 'readwrite', (t) => {
    t.objectStore('meta').put(meta);
  });
}

export function deleteDoc(id: string) {
  return tx(['meta', 'body'], 'readwrite', (t) => {
    t.objectStore('meta').delete(id);
    t.objectStore('body').delete(id);
  });
}

export const getSetting = <T>(key: string) => tx<T>(['settings'], 'readonly', (t) => t.objectStore('settings').get(key));
export function setSetting(key: string, value: unknown) {
  return tx(['settings'], 'readwrite', (t) => {
    t.objectStore('settings').put(value, key);
  });
}

export async function hashText(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf).slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
}
