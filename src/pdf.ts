// Extracts text lines from a PDF with pdf.js. Runs entirely in the browser.
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { RawLine, RawPage } from './text';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

interface Item {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL: boolean;
}

export async function extractPdf(data: ArrayBuffer, onProgress: (page: number, total: number) => void): Promise<RawPage[]> {
  const task = pdfjs.getDocument({ data });
  const doc = await task.promise;
  const pages: RawPage[] = [];
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      onProgress(n, doc.numPages);
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      pages.push({ lines: toLines(content.items as Item[], vp.height) });
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  return pages;
}

/** Group text items into lines, keeping the PDF's own reading order. */
function toLines(items: Item[], pageHeight: number): RawLine[] {
  const lines: RawLine[] = [];
  let cur: { parts: string[]; x: number; y: number; right: number; s: number; base: number } | null = null;
  const end = () => {
    if (cur) {
      const t = cur.parts.join('').replace(/\s+/g, ' ').trim();
      if (t) lines.push({ t, x: r(cur.x), y: r(cur.y), w: r(cur.right - cur.x), s: r(cur.s) });
    }
    cur = null;
  };
  for (const it of items) {
    if (!('str' in it)) continue;
    const size = Math.hypot(it.transform[2], it.transform[3]) || it.height || 10;
    const x = it.transform[4];
    const y = pageHeight - it.transform[5] - size;
    if (it.str) {
      if (cur && Math.abs(y - cur.y) > size * 0.5) {
        // Same visual line? Allow small baseline shifts (sub/superscripts) but otherwise start a new line.
        end();
      }
      const base = pageHeight - it.transform[5];
      let str = it.str;
      if (!cur) cur = { parts: [], x, y, right: x, s: size, base };
      else {
        // Raised, smaller numbers are exponents (10²³ comes out of the PDF as "10" + raised "23").
        if (size < cur.s * 0.85 && base < cur.base - cur.s * 0.2 && /^[-−–+]?\d{1,3}$/.test(str.trim())) str = '^' + str.trim();
        const gap = x - cur.right;
        const last = cur.parts[cur.parts.length - 1] ?? '';
        if (gap > size * 0.15 && !/\s$/.test(last) && !/^[\s^]/.test(str)) cur.parts.push(' ');
        if (size > cur.s) {
          cur.s = size;
          cur.base = base;
        }
      }
      cur.parts.push(str);
      cur.right = Math.max(cur.right, x + it.width);
      cur.x = Math.min(cur.x, x);
    }
    if (it.hasEOL) end();
  }
  end();
  return lines;
}

const r = (n: number) => Math.round(n * 10) / 10;
