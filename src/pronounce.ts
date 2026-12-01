// Small, safe pronunciation fixes applied just before speaking.
// The text on screen is never changed.

const ELEMENTS = new Set(
  ('H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe ' +
    'Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr').split(' ')
);

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function cardinal(n: number): string {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : '');
  if (n < 1000) return ONES[Math.floor(n / 100)] + ' hundred' + (n % 100 ? ' ' + cardinal(n % 100) : '');
  return String(n);
}

const ORD_IRREGULAR: Record<string, string> = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };

export function ordinal(n: number): string {
  const words = cardinal(n);
  if (/\d/.test(words)) return words + 'th';
  const m = words.match(/^(.*?)([a-z]+)$/)!;
  const last = m[2];
  let o: string;
  if (ORD_IRREGULAR[last]) o = ORD_IRREGULAR[last];
  else if (last.endsWith('y')) o = last.slice(0, -1) + 'ieth';
  else o = last + 'th';
  return m[1] + o;
}

const SUPERSCRIPTS: Record<string, string> = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-', '⁺': '+' };
const SUBSCRIPTS: Record<string, string> = { '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9' };

function powerPhrase(exp: string): string {
  const neg = /^[-−–]/.test(exp);
  const n = parseInt(exp.replace(/^[-−–+]/, ''), 10);
  if (isNaN(n)) return '';
  if (n === 2 && !neg) return 'ten squared';
  if (n === 3 && !neg) return 'ten cubed';
  return `ten to the ${neg ? 'negative ' : ''}${ordinal(n)}`;
}

/** Split "H2SO4" into element/count parts, or return null if it isn't a plausible formula. */
// Two-letter symbols that, standing alone, are much more likely to be a word or abbreviation
// ("He said", "in", "as", "No.", "Th", "Fr.", "Md") or the unit pascal ("101 Pa").
const LONE_SYMBOL_WORDS = new Set('He Be In As At No Am Re Er Es Ho La Mo Po Ba Ta Th Fr Md Pa'.split(' '));

function parseFormula(tok: string): string[] | null {
  const parts = tok.match(/[A-Z][a-z]?|\d+/g);
  if (!parts || parts.join('') !== tok) return null;
  if (/^\d/.test(tok)) return null;
  for (const p of parts) if (!/^\d+$/.test(p) && !ELEMENTS.has(p)) return null;
  // Needs a count (CO2) or a two-letter symbol among 2+ elements (NaCl, KCl, NaOH).
  // All-caps words without numbers ("NO", "US", "HIS") are left alone, and so is any single
  // symbol ("He", "In", "As"); no ordinary English word matches these rules.
  if (/\d/.test(tok)) return parts;
  if (parts.length >= 2 && /[a-z]/.test(tok)) return parts;
  // A lone two-letter symbol (Si, Fe, Mg) — unless it's an everyday word or abbreviation.
  if (parts.length === 1 && tok.length === 2 && !LONE_SYMBOL_WORDS.has(tok)) return parts;
  return null;
}

// The voice reads a lone "A" as the word "a" ("uh"); "eigh" makes it say the letter name "ay".
const letterName = (c: string) => (c === 'A' ? 'eigh' : c);

/** NaCl → "N eigh C L" (spoken "en ay see el"), H2SO4 → "H 2 S O 4". */
function speakFormula(parts: string[]): string {
  return parts.map((p) => (/^\d+$/.test(p) ? p : p.toUpperCase().split('').map(letterName).join(' '))).join(' ');
}

const SYMBOLS: [RegExp, string][] = [
  [/°\s?C\b/g, ' degrees Celsius'],
  [/°\s?F\b/g, ' degrees Fahrenheit'],
  [/°\s?K\b/g, ' kelvin'],
  [/°/g, ' degrees'],
  [/Δ/g, 'delta '],
  [/δ/g, 'delta '],
  [/±/g, ' plus or minus '],
  [/≈/g, ' approximately '],
  [/≠/g, ' not equal to '],
  [/≤/g, ' less than or equal to '],
  [/≥/g, ' greater than or equal to '],
  [/→|⟶/g, ' yields '],
  [/⇌|⇄/g, ' is in equilibrium with '],
  [/÷/g, ' divided by '],
  [/\s>\s/g, ' greater than '],
  [/\s<\s/g, ' less than '],
  [/·/g, ' '],
  [/≡/g, ' triple bond '],
  [/√/g, ' square root of '],
  [/∞/g, ' infinity'],
  [/∑/g, ' sum of '],
  [/∫/g, ' integral of '],
  [/α/g, ' alpha '],
  [/β/g, ' beta '],
  [/γ/g, ' gamma '],
  [/λ/g, ' lambda '],
  [/[μµ]/g, ' mu '],
  [/π/g, ' pi '],
  [/θ/g, ' theta '],
  [/σ/g, ' sigma '],
  [/Ω/g, ' ohms'],
  [/ε/g, ' epsilon '],
  [/ρ/g, ' rho '],
  [/φ/g, ' phi '],
  [/ω/g, ' omega '],
  [/ν/g, ' nu '],
  [/Σ/g, ' sum of '],
  [/−/g, ' minus '], // the true minus sign (U+2212) only; en dashes stay dashes
];

export function fixPronunciation(input: string): string {
  let s = input;
  s = s.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+/g, (m) => '^' + m.split('').map((c) => SUPERSCRIPTS[c]).join(''));
  s = s.replace(/[₀-₉]/g, (c) => SUBSCRIPTS[c]);

  // Scientific notation: "6.02 × 10^23", "×10^-5", "x 10^23"
  s = s.replace(/\s*[×x✕*]\s*10\s*\^\s*\(?\s*([-−–+]?\d{1,3})\)?/g, (_m, e) => {
    const p = powerPhrase(e);
    return p ? ` times ${p} ` : _m;
  });
  s = s.replace(/\b10\s*\^\s*\(?\s*([-−–+]?\d{1,3})\s*\)?/g, (_m, e) => (powerPhrase(e) ? powerPhrase(e) + ' ' : _m));

  // Slashes: units read "per" (g/mol → "g per mol"); fractions and divisions read "over"
  // (1/8 → "1 over 8", hc/λ → "hc over lambda"). Others ("and/or") are left alone.
  s = s.replace(/\b(k?g|mg|m?mol|m?L|[cmnk]?m|s|k?J|K|atm|k?Pa|Hz|eV)\s*\/\s*(k?g|m?mol|m?L|[cmnk]?m|s|k?J|K|atm|k?Pa)\b/g, '$1 per $2');
  s = s.replace(/([\d)\]])\s*\/\s*(?=[\d(√[\p{L}])/gu, '$1 over ');
  s = s.replace(/(\p{L})\s*\/\s*(?=[α-ωΑ-Ω√(])/gu, '$1 over ');

  // Ranges: "5–10" → "5 to 10", "Na–Ar" → "Na to Ar" (but "carbon–carbon" stays).
  s = s.replace(/([\dA-Za-z])–(?=[\dA-Z])/g, '$1 to ');

  // Band gap "Eg" (E with subscript g) — otherwise the voice expands it to "for example".
  s = s.replace(/\bEg\b/g, 'E g');

  // Orbital notation: "sp^3" → "S P 3", "4s^2" → "4 S 2" (electron counts, not powers)
  s = s.replace(/\b(\d?)(sp|[spdf])\^(\d{1,2})(?![\d.])/g, (_m, n, orb, k) => `${n ? n + ' ' : ''}${orb.toUpperCase().split('').join(' ')} ${k} `);

  // Other exponents: m^2 → "m squared", x^4 → "x to the fourth"
  s = s.replace(/([\p{L}\d)])\s*\^\s*([-−–]?)(\d{1,3})\b/gu, (_m, b, neg, n) => {
    const k = +n;
    if (!neg && k === 2) return `${b} squared`;
    if (!neg && k === 3) return `${b} cubed`;
    return `${b} to the ${neg ? 'negative ' : ''}${ordinal(k)}`;
  });

  // Chemical formulas, letter by letter: CO2 → "C O 2", H2SO4 → "H 2 S O 4"
  s = s.replace(/\b[A-Z][A-Za-z0-9]{1,15}\b/g, (tok) => {
    const parts = parseFormula(tok);
    return parts ? speakFormula(parts) : tok;
  });

  // "C ≡ C triple bond" / "C = C double bond": the words already name the bond.
  s = s.replace(/\s*[≡=]\s*(?=[A-Z][a-z]?\s+(?:triple|double) bond)/g, ' ');

  s = s.replace(/(\d)\s*×\s*(\d)/g, '$1 times $2');
  s = s.replace(/×/g, ' times ');
  for (const [re, rep] of SYMBOLS) s = s.replace(re, rep);
  return s.replace(/\s{2,}/g, ' ').trim();
}
