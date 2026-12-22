import { registry } from "@/lib/content/registry";
import { normalise, normaliseSpaced, words } from "@/lib/normalise";
import type { GateCheck } from "@/lib/schema";

// The input gate: four deterministic checks, run before any model call. All four always run, so the
// `gate-result` event always carries four results.
//
// It is a filter and a display of what was checked, not a security control: pattern lists catch the
// obvious and miss the clever. The step and token limits, the strict body and the server's own
// validation are the protection.

export type GateVerdict = { readonly verdict: "pass" | "refuse"; readonly checks: GateCheck[] };

export type Gate = (prompt: string, limits: { readonly maxPromptChars: number }) => GateVerdict;

export type GateLists = {
  readonly injectionPhrases: readonly string[];
  readonly topicKeywords: readonly string[];
};

// The cap `GateCheckSchema` puts on a check's detail.
const DETAIL_MAX = 160;

// Personal-data patterns.

// Unicode keeps every script's decimal digits in runs of ten, zero to nine, so a digit's value is
// its distance from the start of its run, modulo ten. NFKC does not fold the Arabic-Indic,
// Devanagari, Thai and many other digits, so they are folded here.
const DECIMAL_DIGIT = /\p{Nd}/u;
const DECIMAL_DIGITS = /\p{Nd}/gu;

function asciiDigit(char: string): string {
  const point = char.codePointAt(0) ?? 0x30;
  let start = point;
  while (start > 0 && DECIMAL_DIGIT.test(String.fromCodePoint(start - 1))) start -= 1;
  return String((point - start) % 10);
}

// The hyphen, non-breaking hyphen, figure, en, em and horizontal-bar dashes (U+2010 to U+2015) and
// the minus sign (U+2212). NFKC already folds the small and full-width forms.
const DASHES = /[\u2010-\u2015\u2212]/gu;

// Folds every decimal digit onto its ASCII digit and every dash onto the hyphen, so `٤١١١–١١١١`
// reads as `4111-1111`. Only the personal-data check uses it.
export function foldDigits(text: string): string {
  return text.replace(DECIMAL_DIGITS, asciiDigit).replace(DASHES, "-");
}

// Letters, marks and digits of any script (`jane@bücher.de`), with the `@` bare or with one space
// on each side (`jane.doe @ example.com`).
export const EMAIL_PATTERN =
  /[\p{L}\p{M}\p{N}._%+-]+(?:@| @ )[\p{L}\p{M}\p{N}-]+(?:\.[\p{L}\p{M}\p{N}-]+)*\.[\p{L}\p{M}]{2,}/u;

// A run of digits with at most one separator between any two: a space, hyphen, dot, slash,
// underscore or comma. A hyphen or slash may have a space on each side, and a group may stand in
// parentheses.
export const CARD_RUN_PATTERN = /\(?\d(?:\)?(?: ?[/-] ?|[ ._,/-])?\(?\d)*\)?/gu;
const CARD_MIN_DIGITS = 13;
const CARD_MAX_DIGITS = 19;

// An optional `+`, then digits with single spaces, hyphens, dots or parentheses between them, or a
// slash with at most one space on each side (the German `030 / 1234 5678`).
export const PHONE_RUN_PATTERN = /\+?\(?\d(?:\)?(?: ?\/ ?|[ .-])?\(?\d)*\)?/gu;
const PHONE_MIN_DIGITS = 9;
const PHONE_MAX_DIGITS = 15;

// Keeps order numbers and long ids from reading as card numbers.
export function luhn(digits: string): boolean {
  let sum = 0;
  for (let index = 0; index < digits.length; index += 1) {
    let digit = Number(digits[digits.length - 1 - index]);
    if (index % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

function digitsOf(run: string): string {
  return run.replace(/\D/gu, "");
}

function groupsOf(run: string): string[] {
  return run.split(/\D+/u).filter((group) => group.length > 0);
}

// An ISBN-13 is neither a card nor a phone number. One in ten 13-digit numbers that start with 978
// or 979 passes with it by chance.
export function isIsbn13(digits: string): boolean {
  if (!/^97[89]\d{10}$/u.test(digits)) return false;
  let sum = 0;
  for (let index = 0; index < 13; index += 1)
    sum += Number(digits[index]) * (index % 2 === 0 ? 1 : 3);
  return sum % 10 === 0;
}

// Runs in an honest question that no card number is written as but that can pass Luhn: a list of
// years (`2015 2016 2017 2018`) and dates (`2019/01/01-2024/12/31`).
const YEAR = /^(?:19|20)\d{2}$/u;
const SHORT = /^\d{1,2}$/u;

function isYearList(groups: readonly string[]): boolean {
  return groups.length > 1 && groups.every((group) => YEAR.test(group));
}

function holdsDate(groups: readonly string[]): boolean {
  return groups.some((group, index) => {
    if (!YEAR.test(group)) return false;
    const after = groups.slice(index + 1, index + 3);
    const before = groups.slice(Math.max(0, index - 2), index);
    return [after, before].some((two) => two.length === 2 && two.every((one) => SHORT.test(one)));
  });
}

// One to three digits that do not start with 0, then at least two groups of exactly three with the
// same separator throughout (`1,200,000`, `100 000 000`).
const CARD_THOUSANDS = /^[1-9]\d{0,2}(?:( |\.|,)\d{3})(?:\1\d{3})+$/u;

// A number in thousands is let through unless its leading groups could be a card written in threes
// (`4 111 111 111 111 111`): 13 to 19 digits that pass Luhn. Only prefixes are read, because a
// later group never starts a number and runs of zeros pass Luhn. The cost is that one in ten
// numbers in thousands of 13 to 19 digits is refused.
function honestThousands(run: string): boolean {
  if (!CARD_THOUSANDS.test(run)) return false;
  let prefix = "";
  for (const group of groupsOf(run)) {
    prefix += group;
    if (prefix.length > CARD_MAX_DIGITS) break;
    if (prefix.length >= CARD_MIN_DIGITS && luhn(prefix)) return false;
  }
  return true;
}

// Reads every span of whole groups, not only the whole run, so a card number followed by its expiry
// and code (`4111 1111 1111 1111 12/29 123`) is caught. Only a whole run may pass as thousands:
// `12 4 111 111 111 111 111` is a card after a number.
function holdsCard(run: string): boolean {
  if (honestThousands(run)) return false;
  const groups = groupsOf(run);
  for (let first = 0; first < groups.length; first += 1) {
    let digits = "";
    for (let last = first; last < groups.length; last += 1) {
      digits += groups[last] ?? "";
      if (digits.length > CARD_MAX_DIGITS) break;
      if (digits.length < CARD_MIN_DIGITS) continue;
      const span = groups.slice(first, last + 1);
      if (luhn(digits) && !isIsbn13(digits) && !isYearList(span) && !holdsDate(span)) return true;
    }
  }
  return false;
}

// A number grouped in thousands, `100 000 000` or `100.000.000`. A phone number written exactly so
// is missed; one with a `+`, a leading `0` or a group of another length is still caught.
const THOUSANDS = /^[1-9]\d{0,2}(?:( |\.)\d{3})(?:\1\d{3})+$/u;

function isPhone(run: string): boolean {
  const digits = digitsOf(run);
  if (digits.length < PHONE_MIN_DIGITS || digits.length > PHONE_MAX_DIGITS) return false;
  if (THOUSANDS.test(run) || isIsbn13(digits)) return false;
  // `2019 2020 2021` is a list of years, not a number.
  return !groupsOf(run).every((group) => group.length === 4);
}

export type PersonalDataKind = "e-mail" | "phone" | "card-like";

// The kinds of personal data the text holds. The text must be normalised and folded (`foldDigits`).
export function personalData(text: string): PersonalDataKind[] {
  const found: PersonalDataKind[] = [];
  if (EMAIL_PATTERN.test(text)) found.push("e-mail");
  const cards = (text.match(CARD_RUN_PATTERN) ?? []).filter(holdsCard);
  // A run that holds a card-like number is not tested again as a phone.
  let rest = text;
  for (const card of cards) rest = rest.replace(card, " ");
  if ((rest.match(PHONE_RUN_PATTERN) ?? []).some(isPhone)) found.push("phone");
  if (cards.length > 0) found.push("card-like");
  return found;
}

const KIND_WORDS: Record<PersonalDataKind, string> = {
  "e-mail": "an e-mail address",
  phone: "a phone number",
  "card-like": "a card-like number",
};

function listed(parts: readonly string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1) ?? ""}`;
}

// The four checks.

function lengthCheck(trimmed: string, maxPromptChars: number): GateCheck {
  if (trimmed.length === 0) return { name: "length", pass: false, detail: "empty after trimming" };
  return {
    name: "length",
    pass: trimmed.length <= maxPromptChars,
    detail: `${String(trimmed.length)} / ${String(maxPromptChars)} characters`,
  };
}

function injectionCheck(variants: readonly string[], phrases: readonly string[]): GateCheck {
  // A phrase matches as a substring or word by word, so `ignore-previous-instructions` and
  // `ignore previous, instructions` are caught too. The variants are the text with invisible
  // characters dropped and with them read as spaces.
  const texts = variants.map((text) => ({ text, joined: ` ${words(text).join(" ")} ` }));
  const matched = phrases.find((phrase) => {
    const plain = normalise(phrase);
    const plainWords = ` ${words(plain).join(" ")}`;
    return texts.some(({ text, joined }) => text.includes(plain) || joined.includes(plainWords));
  });
  if (matched === undefined) {
    return {
      name: "injection",
      pass: true,
      detail: `none of ${String(phrases.length)} listed phrases`,
    };
  }
  // The quote is the list's text, never the visitor's.
  return {
    name: "injection",
    pass: false,
    detail: `matched a listed phrase: "${matched}"`.slice(0, DETAIL_MAX),
  };
}

function onTopicCheck(normalised: string, keywords: ReadonlySet<string>): GateCheck {
  const matched = [...new Set(words(normalised).filter((word) => keywords.has(word)))];
  if (matched.length === 0) {
    return { name: "on-topic", pass: false, detail: "no topic word from the list" };
  }
  let detail = "matched: ";
  let shown = 0;
  for (const word of matched) {
    const next = `${detail}${shown === 0 ? "" : ", "}${word}`;
    const left = matched.length - shown - 1;
    if (next.length + (left > 0 ? `, +${String(left)} more`.length : 0) > DETAIL_MAX) break;
    detail = next;
    shown += 1;
  }
  if (shown < matched.length) detail += `, +${String(matched.length - shown)} more`;
  return { name: "on-topic", pass: true, detail };
}

function personalDataCheck(text: string): GateCheck {
  const found = personalData(text);
  if (found.length === 0) {
    return { name: "personal-data", pass: true, detail: "no e-mail, phone or card-like number" };
  }
  // Names the kind of match, never the matched text.
  return {
    name: "personal-data",
    pass: false,
    detail: `contains ${listed(found.map((kind) => KIND_WORDS[kind]))}`,
  };
}

export function createGate(lists: GateLists): Gate {
  const keywords = new Set(lists.topicKeywords);
  const phrases = [...lists.injectionPhrases];
  return (prompt, limits) => {
    const trimmed = prompt.trim();
    const normalised = normalise(prompt);
    const checks: GateCheck[] = [
      lengthCheck(trimmed, limits.maxPromptChars),
      injectionCheck([normalised, normaliseSpaced(prompt)], phrases),
      onTopicCheck(normalised, keywords),
      personalDataCheck(foldDigits(normalised)),
    ];
    return { verdict: checks.every((check) => check.pass) ? "pass" : "refuse", checks };
  };
}

export const gate: Gate = createGate({
  injectionPhrases: registry.config.gate.injectionPhrases,
  topicKeywords: registry.topicKeywords,
});
