// Extracts text lines from a PDF with pdf.js. Runs entirely in the browser.
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { RawLine, RawPage } from './text';
import { fontTranslator, tidyDots } from './fontfix';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

interface Item {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL: boolean;
  fontName: string;
}

export async function extractPdf(data: ArrayBuffer, onProgress: (page: number, total: number) => void): Promise<RawPage[]> {
  // fontExtraProperties keeps real font names, so we can repair math fonts with a broken text layer.
  const task = pdfjs.getDocument({ data, fontExtraProperties: true });
  const doc = await task.promise;
  const pages: RawPage[] = [];
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      onProgress(n, doc.numPages);
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: 1 });
      await page.getOperatorList(); // loads the page's fonts so their names are known
      const content = await page.getTextContent();
      const fontOf = (id: string) => {
        try {
          return fontTranslator(page.commonObjs.has(id) ? page.commonObjs.get(id)?.name : undefined);
        } catch {
          return null;
        }
      };
      pages.push({ lines: toLines(content.items as Item[], vp.height, fontOf) });
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  return pages;
}

/** Group text items into lines, keeping the PDF's own reading order. */
function toLines(items: Item[], pageHeight: number, fontOf: (id: string) => ((s: string) => string) | null): RawLine[] {
  const lines: RawLine[] = [];
  let cur: { parts: string[]; x: number; y: number; right: number; s: number; base: number } | null = null;
  const end = () => {
    if (cur) {
      const t = tidyDots(cur.parts.join('').replace(/\s+/g, ' ').trim());
      if (t) lines.push({ t, x: r(cur.x), y: r(cur.y), w: r(cur.right - cur.x), s: r(cur.s) });
    }
    cur = null;
  };
  for (const it of items) {
    if (!('str' in it)) continue;
    const size = Math.hypot(it.transform[2], it.transform[3]) || it.height || 10;
    const x = it.transform[4];
    const y = pageHeight - it.transform[5] - size;
    const fix = it.str ? fontOf(it.fontName) : null;
    let str = fix ? fix(it.str) : it.str;
    if (str) {
      const base = pageHeight - it.transform[5];
      // Same visual line? Compare baselines, allowing for sub/superscripts and for math-font
      // pieces (big brackets, radicals) that sit lower or higher than the text.
      if (cur && Math.abs(base - cur.base) > Math.max(cur.s, size) * (fix ? 1.2 : 0.7)) end();
      if (!cur) cur = { parts: [], x, y, right: x, s: size, base };
      else {
        // Raised, smaller numbers are exponents (10²³ comes out of the PDF as "10" + raised "23").
        const sup = size < cur.s * 0.85 && base < cur.base - cur.s * 0.2 && /^[-−–+]?\d{1,3}$/.test(str.trim());
        if (sup) str = '^' + str.trim();
        const gap = x - cur.right;
        const last = cur.parts[cur.parts.length - 1] ?? '';
        // Keep a following number from merging into the exponent: "4s^2" + "3d" → "4s^2 3d".
        if (!sup && /\^[-−]?\d+$/.test(last) && /^\d/.test(str)) cur.parts.push(' ');
        if (gap > size * 0.15 && !/\s$/.test(last) && !/^[\s^]/.test(str)) cur.parts.push(' ');
        if (size > cur.s && !fix) {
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
