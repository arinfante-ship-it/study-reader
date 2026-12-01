// Some publishers (e.g. Pearson) draw math symbols with special fonts whose text layer stores
// the wrong characters: the page shows "(1/8) × 8" but the text says "11>82 * 8".
// This translates those characters back, based on the font each piece of text uses.
// Tables were worked out by rendering every glyph in a real Pearson chapter and comparing.

const GREEK: Record<string, string> = {
  // PearsonMATHPRO01 uses the classic "Symbol" font layout for Greek letters.
  a: 'α', b: 'β', g: 'γ', d: 'δ', e: 'ε', z: 'ζ', h: 'η', q: 'θ', i: 'ι', k: 'κ', l: 'λ', m: 'μ',
  n: 'ν', x: 'ξ', p: 'π', r: 'ρ', s: 'σ', t: 'τ', u: 'υ', f: 'φ', c: 'χ', y: 'ψ', w: 'ω',
  G: 'Γ', D: 'Δ', Q: 'Θ', L: 'Λ', X: 'Ξ', P: 'Π', S: 'Σ', F: 'Φ', Y: 'Ψ', W: 'Ω',
};

// Delimiter fonts: 1 2 = ( ), 3 4 = [ ], > = /, a b = large ( ).
const DELIMS: Record<string, string> = { '1': '(', '2': ')', '3': '[', '4': ']', '>': '/', a: '(', b: ')' };

const PEARSON_MATHPRO: Record<string, Record<string, string>> = {
  '01': GREEK,
  '02': { '*': '×', '-': '−', '¬': '—', '“': '=', '‚': '≡', '¡': '⟶', '7': '>' },
  '07': { g: 'Σ' },
  '17': DELIMS,
  '18': DELIMS,
  '20': { '1': '√', '2': '√' }, // radical signs in two sizes
};

/** Returns a translator for a PDF font name, or null if the font's text is fine as-is. */
export function fontTranslator(fontName: string | undefined): ((s: string) => string) | null {
  if (!fontName) return null;
  const m = /PearsonMATHPRO(\d+)/i.exec(fontName);
  if (!m) return null;
  const table = PEARSON_MATHPRO[m[1].padStart(2, '0')];
  if (m[1] === '11') {
    // "@" is a centered dot (J·s, L·atm/K·mol) or, before a word, a hyphen (sp³-hybridized).
    return (s) => s.replace(/@/g, '·');
  }
  if (!table) return null;
  return (s) => s.replace(/./gu, (c) => (c in table ? table[c] : c));
}

/** Tidies a joined line: "sp3·hybridized" → "sp3-hybridized", and keeps exponents together. */
export function tidyDots(s: string): string {
  return s
    .replace(/·(?=[a-z]{3,})/g, '-')
    .replace(/\s+\^/g, '^') // "4πr ^3" → "4πr^3"
    .replace(/[−–-]\^(\d)/g, '^−$1'); // raised minus sign: "10−^34" → "10^−34"
}
