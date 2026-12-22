// Text normalisation shared by the input gate, the config's validation and the content registry, so
// a keyword and a question are compared in the same form. It imports nothing, which avoids a cycle
// between those three.

// Characters that draw nothing and can hide inside a word, written as escapes so a reader can see
// them:
//   U+00AD soft hyphen; U+034F combining grapheme joiner; U+061C Arabic letter mark;
//   U+115F, U+1160, U+3164, U+FFA0 the Hangul fillers (NFKC folds U+3164 and U+FFA0 onto U+1160,
//   so the folded forms are listed too); U+180E Mongolian vowel separator;
//   U+200B to U+200F zero-width characters and direction marks;
//   U+202A to U+202E bidirectional embeddings and overrides;
//   U+2060 to U+206F word joiner, invisible operators, bidirectional isolates and the deprecated
//   format characters; U+FE00 to U+FE0F variation selectors; U+FEFF byte-order mark;
//   U+E0000 to U+E007F tag characters.
// U+034F and the variation selectors are combining characters, so they stand outside the bracket,
// where a class could misread them as part of a sequence.
const INVISIBLE =
  /[\u00AD\u061C\u115F\u1160\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\u{E0000}-\u{E007F}]|\u034F|[\uFE00-\uFE0F]/gu;

function folded(text: string, invisible: string): string {
  return text
    .normalize("NFKC")
    .replace(INVISIBLE, invisible)
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim();
}

// NFKC, invisible characters removed, lower case, runs of whitespace as one space, trimmed.
// Homoglyphs from other scripts are not folded; that is a known gap.
export function normalise(text: string): string {
  return folded(text, "");
}

// The same, with each invisible character read as a space: `previous<U+200B>instructions` is two
// words here and one word above. The gate's injection check reads both.
export function normaliseSpaced(text: string): string {
  return folded(text, " ");
}

// Splits normalised text on anything that is not a letter or digit.
export function words(normalised: string): string[] {
  return normalised.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 0);
}
