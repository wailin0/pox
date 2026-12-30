/**
 * Burmese (Myanmar script) Unicode utilities: Zawgyi detection, conversion to
 * Unicode NFC, search normalization, and Myanmar collation.
 */

const MYANMAR_COLLATOR = new Intl.Collator('my');

/**
 * Patterns that never occur in valid Burmese Unicode (U+1000-U+109F) but are
 * characteristic of Zawgyi-One encoding:
 * - Exclusive Zawgyi codepoints (U+1033, U+1034, U+105A, U+1060-U+1097)
 * - Visual-order vowel E (U+1031) not preceded by a consonant or medial
 * - Visual-order medial RA (U+103B in Zawgyi) not preceded by a consonant
 * - Virama (U+1039) used as visible asat (not followed by a consonant, or
 *   preceded by a vowel/medial/non-kinzi asat)
 * - Zawgyi medial YA (U+103A) followed by vowels or medials
 * - Reversed medial order U+103D U+103C
 */
const ZAWGYI_PATTERNS: readonly RegExp[] = [
  /(?:\u1033|\u1034|\u105A|[\u1060-\u1097])/,
  /(?:^|(?![\u1000-\u1021])(?![\u103B-\u103E])[\s\S])\u1031/,
  /(?:^|[^\u1000-\u1021])\u103B/,
  /\u1039(?![\u1000-\u1021])/,
  /(?:[\u102B-\u1038]|[\u103B-\u103E])\u1039/,
  /\u103A(?:[\u102B-\u1032]|\u1036|[\u103B-\u103E])/,
  /\u103D\u103C/,
];

// Private-use placeholders used during Zawgyi -> Unicode conversion so Zawgyi
// and Unicode codepoints in U+1039..U+103E never collide across rewrite steps.
const PUA_ASAT = '\uE03A';
const PUA_MEDIAL_YA = '\uE03B';
const PUA_MEDIAL_RA = '\uE03C';
const PUA_MEDIAL_WA = '\uE03D';
const PUA_MEDIAL_HA = '\uE03E';

const ZAWGYI_SUBSCRIPT_MAP: Readonly<Record<string, string>> = {
  '\u1060': '\u1039\u1000',
  '\u1061': '\u1039\u1001',
  '\u1062': '\u1039\u1002',
  '\u1063': '\u1039\u1003',
  '\u1065': '\u1039\u1005',
  '\u1066': '\u1039\u1006',
  '\u1067': '\u1039\u1006',
  '\u1068': '\u1039\u1007',
  '\u1069': '\u1039\u1008',
  '\u106C': '\u1039\u100B',
  '\u106D': '\u1039\u100C',
  '\u106E': '\u100D\u1039\u100D',
  '\u106F': '\u100D\u1039\u100E',
  '\u1070': '\u1039\u100F',
  '\u1071': '\u1039\u1010',
  '\u1072': '\u1039\u1010',
  '\u1073': '\u1039\u1011',
  '\u1074': '\u1039\u1011',
  '\u1075': '\u1039\u1012',
  '\u1076': '\u1039\u1013',
  '\u1077': '\u1039\u1014',
  '\u1078': '\u1039\u1015',
  '\u1079': '\u1039\u1016',
  '\u107A': '\u1039\u1017',
  '\u107B': '\u1039\u1018',
  '\u107C': '\u1039\u1019',
  '\u1085': '\u1039\u101C',
  '\u1091': '\u100F\u1039\u100D',
  '\u1092': '\u100B\u1039\u100C',
  '\u1096': `\u1039\u1010${PUA_MEDIAL_WA}`,
  '\u1097': '\u100B\u1039\u100B',
};

/**
 * Heuristically detects whether a string contains Zawgyi-encoded Myanmar text.
 */
export function isLikelyZawgyi(text: string): boolean {
  if (text.length === 0) {
    return false;
  }
  return ZAWGYI_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Converts common Zawgyi-One text patterns into canonical Myanmar Unicode NFC.
 */
export function zawgyiToUnicode(text: string): string {
  if (text.length === 0) {
    return text;
  }

  let out = text;

  // 1. Standalone letters and ligatures specific to Zawgyi
  out = out
    .replace(/\u106A/g, '\u1009')
    .replace(/\u106B/g, '\u100A')
    .replace(/\u1025\u102E/g, '\u1026')
    .replace(/\u108F/g, '\u104E')
    .replace(/\u1090/g, '\u101B')
    .replace(/\u1086/g, '\u103F')
    .replace(/\u105A/g, `\u102B${PUA_ASAT}`)
    .replace(/\u108E/g, '\u102D\u1036')
    .replace(/\u1033/g, '\u102F')
    .replace(/\u1034/g, '\u1030')
    .replace(/[\u1094\u1095]/g, '\u1037');

  // 2. Map Zawgyi asat & medials to collision-free placeholders
  out = out
    .replace(/\u1039/g, PUA_ASAT)
    .replace(/[\u103A\u107D]/g, PUA_MEDIAL_YA)
    .replace(/(?:\u103B|[\u107E-\u1084])/g, PUA_MEDIAL_RA)
    .replace(/\u103C/g, PUA_MEDIAL_WA)
    .replace(/[\u103D\u1087]/g, PUA_MEDIAL_HA)
    .replace(/[\u103E\u108A]/g, `${PUA_MEDIAL_WA}${PUA_MEDIAL_HA}`)
    .replace(/\u1088/g, `${PUA_MEDIAL_HA}\u102F`)
    .replace(/\u1089/g, `${PUA_MEDIAL_HA}\u1030`);

  // 3. Replace Zawgyi stacked subscript codepoints with Unicode virama + consonant
  out = out.replace(
    /(?:[\u1060-\u1063\u1065-\u1069\u106C-\u107C]|\u1085|\u1091|\u1092|\u1096|\u1097)/g,
    (ch) => ZAWGYI_SUBSCRIPT_MAP[ch] ?? ch,
  );

  // 4. Reorder kinzi (U+1064, U+108B-U+108D) from after consonant to before consonant
  out = out
    .replace(/([\u1000-\u1021])\u1064/g, `\u1004${PUA_ASAT}\u1039$1`)
    .replace(/([\u1000-\u1021])\u108B/g, `\u1004${PUA_ASAT}\u1039$1\u102D`)
    .replace(/([\u1000-\u1021])\u108C/g, `\u1004${PUA_ASAT}\u1039$1\u102E`)
    .replace(/([\u1000-\u1021])\u108D/g, `\u1004${PUA_ASAT}\u1039$1\u1036`);

  // 5. Reorder visual-order vowel E (U+1031) and medial RA (PUA_MEDIAL_RA)
  //    to logical Unicode order: base + optional stack + medials (ya, ra, wa, ha) + vowel E
  out = out.replace(
    /(\u1031)?(\uE03C)?([\u1000-\u1021](?:\u1039[\u1000-\u1021])?)([\uE03B\uE03D\uE03E]*)/g,
    (
      _match,
      vowelE: string | undefined,
      medialRa: string | undefined,
      base: string,
      medials: string,
    ) => {
      if (!vowelE && !medialRa) {
        return `${base}${medials}`;
      }
      const hasYa = medials.includes(PUA_MEDIAL_YA) ? PUA_MEDIAL_YA : '';
      const hasRa = medialRa ? PUA_MEDIAL_RA : '';
      const hasWa = medials.includes(PUA_MEDIAL_WA) ? PUA_MEDIAL_WA : '';
      const hasHa = medials.includes(PUA_MEDIAL_HA) ? PUA_MEDIAL_HA : '';
      return `${base}${hasYa}${hasRa}${hasWa}${hasHa}${vowelE ?? ''}`;
    },
  );

  // 6. Canonicalize medial order when wa/ha were typed reversed
  out = out.replace(/\uE03E\uE03D/g, `${PUA_MEDIAL_WA}${PUA_MEDIAL_HA}`);

  // 7. Restore Unicode codepoints from placeholders and normalize to NFC
  out = out
    .replace(/\uE03A/g, '\u103A')
    .replace(/\uE03B/g, '\u103B')
    .replace(/\uE03C/g, '\u103C')
    .replace(/\uE03D/g, '\u103D')
    .replace(/\uE03E/g, '\u103E');

  return out.normalize('NFC');
}

/**
 * Normalizes text for case-insensitive substring search across English and
 * Myanmar (converting Zawgyi to Unicode NFC when detected).
 */
export function normalizeSearchText(text: string): string {
  const unicode = isLikelyZawgyi(text) ? zawgyiToUnicode(text) : text;
  return unicode.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Compares two strings using Myanmar collation (`Intl.Collator('my')`).
 */
export function compareMyanmar(a: string, b: string): number {
  return MYANMAR_COLLATOR.compare(a, b);
}
