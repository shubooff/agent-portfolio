import { normalise } from "@/lib/normalise";

// Keeps a draft's message only when it is the visitor's own words. A model asked to "write a short
// intro from me" does write one, and the visitor would then approve it under their own name.
//
// The message's words must be a contiguous run of the question's words, ignoring case, punctuation
// and symbols; otherwise the whole message is dropped. The result is always a slice of the question
// or empty, whatever the model passed. Format characters (`\p{Cf}`) are removed from it, because
// `POST /api/contact` refuses a message that holds one.
//
// This cannot tell whether the visitor meant those words as a message, but the visitor sees and may
// change them before anything is sent.

const GRAPHEMES = new Intl.Segmenter("en", { granularity: "grapheme" });
const WHITESPACE = /^\s+$/u;
const WORD = /[\p{L}\p{N}]+/gu;
const CLOSING = /^[.!?…]+/u;
const FORMAT = /\p{Cf}/gu;

type Placed = { readonly key: string; readonly start: number; readonly end: number };

// A text's normalised words, each with its place in the original text. Normalising one grapheme at
// a time keeps those places, and joining the results before splitting keeps a word whole when an
// invisible character sits inside it or a symbol becomes letters (`Acme™` is `acmetm`).
function placedWords(text: string): Placed[] {
  let joined = "";
  const starts: number[] = [];
  const ends: number[] = [];
  for (const { segment, index } of GRAPHEMES.segment(text)) {
    const folded = WHITESPACE.test(segment) ? " " : normalise(segment);
    joined += folded;
    for (let unit = 0; unit < folded.length; unit += 1) {
      starts.push(index);
      ends.push(index + segment.length);
    }
  }
  const placed: Placed[] = [];
  for (const match of joined.matchAll(WORD)) {
    const start = starts[match.index];
    const end = ends[match.index + match[0].length - 1];
    if (start !== undefined && end !== undefined) placed.push({ key: match[0], start, end });
  }
  return placed;
}

/** The visitor's words that `message` quotes, as the question holds them, or `""`. */
export function visitorWords(message: string | undefined, question: string): string {
  if (message === undefined) return "";
  const wanted = placedWords(message).map((word) => word.key);
  if (wanted.length === 0) return "";
  const placed = placedWords(question);
  for (let at = 0; at + wanted.length <= placed.length; at += 1) {
    if (!wanted.every((key, offset) => placed[at + offset]?.key === key)) continue;
    const first = placed[at];
    const last = placed[at + wanted.length - 1];
    if (first === undefined || last === undefined) return "";
    const closing = CLOSING.exec(question.slice(last.end))?.[0] ?? "";
    return question.slice(first.start, last.end + closing.length).replace(FORMAT, "");
  }
  return "";
}
