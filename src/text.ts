// Turns raw extracted lines into clean paragraphs and sentences.

/** One line of text as it appeared on the page. */
export interface RawLine {
  t: string; // text
  x: number; // left edge
  y: number; // top edge (grows downward)
  w: number; // width
  s: number; // font size
}
export interface RawPage {
  lines: RawLine[];
}

export interface Sentence {
  text: string;
  page: number; // 1-based
  para: number;
}
export interface Paragraph {
  page: number;
  first: number; // index of first sentence
  last: number; // index of last sentence (inclusive)
  heading: boolean;
}
export interface BuiltDoc {
  sentences: Sentence[];
  paragraphs: Paragraph[];
  pageCount: number;
}

export interface CleanOptions {
  dropJunk: boolean;
}

const TERMINAL = /[.?!:;]["'”’)\]]*$/;
const SENTENCE_END = /[.?!]["'”’)\]]*$/;

function normalizeForRepeat(t: string): string {
  return t.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
}

const PAGE_NUMBER = /^(?:page\s+)?\d{1,4}(?:\s*(?:of|\/)\s*\d{1,4})?$/i;
const ROMAN = /^(?:[ivxlcdm]{1,7}|[IVXLCDM]{1,7})$/;

/** True for lines that are probably figure labels, axis ticks or other junk. */
export function isJunkLine(t: string): boolean {
  const s = t.trim();
  if (!s) return true;
  const letters = (s.match(/\p{L}/gu) || []).length;
  if (letters < 2 && !SENTENCE_END.test(s)) return true;
  const tokens = s.split(/\s+/);
  if (tokens.length >= 2) {
    const single = tokens.filter((w) => w.replace(/[^\p{L}\p{N}]/gu, '').length <= 1 && !/^(a|A|I|&)$/.test(w)).length;
    if (single / tokens.length >= 0.6) return true;
  }
  // Very short fragments that are not the end of a sentence.
  if (s.length <= 3 && !SENTENCE_END.test(s)) return true;
  return false;
}

/** Remove running headers/footers and page-number lines. Returns kept lines per page. */
function stripRepeats(pages: RawPage[]): RawLine[][] {
  const EDGE = 3;
  const counts = new Map<string, number>();
  pages.forEach((p) => {
    const seen = new Set<string>();
    const n = p.lines.length;
    p.lines.forEach((l, i) => {
      if (i < EDGE || i >= n - EDGE) {
        const k = normalizeForRepeat(l.t);
        if (k && !seen.has(k)) {
          seen.add(k);
          counts.set(k, (counts.get(k) || 0) + 1);
        }
      }
    });
  });
  const minRepeat = Math.max(3, Math.ceil(pages.length * 0.25));
  return pages.map((p) => {
    const n = p.lines.length;
    return p.lines.filter((l, i) => {
      const t = l.t.trim();
      if (!t) return false;
      if (PAGE_NUMBER.test(t)) return false;
      const edge = i < EDGE || i >= n - EDGE;
      if (edge && ROMAN.test(t)) return false;
      if (edge && pages.length >= 4 && (counts.get(normalizeForRepeat(t)) || 0) >= minRepeat) return false;
      return true;
    });
  });
}

function median(nums: number[]): number {
  if (!nums.length) return 0;
  const a = [...nums].sort((x, y) => x - y);
  return a[Math.floor(a.length / 2)];
}

interface ParaDraft {
  text: string;
  marks: { at: number; page: number }[]; // char offset -> page
  heading: boolean;
}

function joinLine(prev: string, next: string): string {
  if (!prev) return next;
  // Rejoin words hyphenated across a line break: "photo-" + "synthesis".
  if (/\p{L}[-­‐]$/u.test(prev) && /^\p{Ll}/u.test(next)) return prev.slice(0, -1) + next;
  if (prev.endsWith('­')) return prev.slice(0, -1) + next;
  return prev + ' ' + next;
}

/** Build paragraphs out of the kept lines, then sentences. */
export function buildDoc(pages: RawPage[], opts: CleanOptions): BuiltDoc {
  const kept = stripRepeats(pages).map((lines) => (opts.dropJunk ? lines.filter((l) => !isJunkLine(l.t)) : lines));

  const drafts: ParaDraft[] = [];
  let cur: ParaDraft | null = null;
  const flush = () => {
    if (cur && cur.text.trim()) drafts.push(cur);
    cur = null;
  };

  kept.forEach((lines, pi) => {
    const page = pi + 1;
    if (!lines.length) return;
    const size = median(lines.map((l) => l.s)) || 10;
    const gaps: number[] = [];
    for (let i = 1; i < lines.length; i++) {
      const g = lines[i].y - lines[i - 1].y;
      if (g > 0 && g < size * 3) gaps.push(g);
    }
    const lineGap = median(gaps) || size * 1.2;
    const left = median(lines.map((l) => l.x));
    const maxW = Math.max(...lines.map((l) => l.w));

    lines.forEach((l, i) => {
      const text = l.t.replace(/\s+/g, ' ').trim();
      if (!text) return;
      const isHeadingSize = l.s > size * 1.15 && text.length < 120;
      let newPara = false;
      if (!cur) newPara = true;
      else if (i === 0) {
        // Page boundary: continue the paragraph only if it clearly ended mid-sentence.
        newPara = TERMINAL.test(cur.text) || cur.heading || isHeadingSize;
      } else {
        const prev = lines[i - 1];
        const gap = l.y - prev.y;
        const prevText = prev.t.trim();
        const sizeChange = Math.abs(l.s - prev.s) > Math.max(prev.s, l.s) * 0.15;
        if (sizeChange) newPara = true;
        else if (gap > lineGap * 1.6) newPara = true;
        else if (TERMINAL.test(prevText) && prev.w < maxW * 0.75 && gap >= 0) newPara = true;
        else if (TERMINAL.test(prevText) && l.x > left + size * 0.8 && gap >= 0) newPara = true;
      }
      if (newPara) {
        flush();
        cur = { text: '', marks: [{ at: 0, page }], heading: isHeadingSize };
      } else if (i === 0 && cur) {
        cur.marks.push({ at: cur.text.length + 1, page });
      }
      cur!.text = joinLine(cur!.text, text);
      if (cur!.heading && !isHeadingSize) cur!.heading = false;
    });
  });
  flush();

  const sentences: Sentence[] = [];
  const paragraphs: Paragraph[] = [];
  drafts.forEach((d) => {
    const pieces = splitSentences(d.text);
    if (!pieces.length) return;
    const pIndex = paragraphs.length;
    const first = sentences.length;
    for (const { text, at } of pieces) {
      let page = d.marks[0].page;
      for (const m of d.marks) if (m.at <= at) page = m.page;
      sentences.push({ text, page, para: pIndex });
    }
    paragraphs.push({ page: sentences[first].page, first, last: sentences.length - 1, heading: d.heading && pieces.length === 1 });
  });
  return { sentences, paragraphs, pageCount: pages.length };
}

const ABBREV =
  /(?:\b(?:fig|figs|eq|eqs|e\.g|i\.e|et al|vs|cf|dr|mr|mrs|ms|prof|no|approx|ch|sec|p|pp|vol|ref|st|jr|sr|inc|ltd|etc|al|ca|resp|min|max|tab|app|vs)\.|\b[A-Z]\.)\s*$/i;

let segmenter: Intl.Segmenter | null = null;

/** Split a paragraph into sentences with Intl.Segmenter, repairing common abbreviation splits. */
export function splitSentences(text: string): { text: string; at: number }[] {
  segmenter ??= new Intl.Segmenter('en', { granularity: 'sentence' });
  const out: { text: string; at: number }[] = [];
  for (const seg of segmenter.segment(text)) {
    const t = seg.segment.trim();
    if (!t) continue;
    const prev = out[out.length - 1];
    const startsLower = /^[\p{Ll}\d(]/u.test(t);
    if (prev && (ABBREV.test(prev.text) || t.length < 3 || (startsLower && !SENTENCE_END.test(prev.text)) || /^[\p{Ll}]/u.test(t) && /\b(?:et al|e\.g|i\.e)\.$/.test(prev.text))) {
      prev.text += ' ' + t;
    } else {
      out.push({ text: t, at: seg.index });
    }
  }
  return out;
}

/** Plain pasted text → one-page raw document. */
export function rawFromPlainText(text: string): RawPage[] {
  const lines: RawLine[] = [];
  let y = 0;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (!line.trim()) {
      y += 24; // blank line → paragraph gap
      continue;
    }
    lines.push({ t: line, x: 0, y, w: line.trim().length, s: 12 });
    y += 14;
  }
  return [{ lines }];
}
