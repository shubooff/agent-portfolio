import type { LivePlay } from "@/lib/agent/live-source";
import { normalise } from "@/lib/normalise";
import type { Command, RunStatus, Ui } from "@/lib/schema";

// The ask box's rules as pure functions: what a submission is, which command a text runs and which
// command chips it shows.

export function isCommandText(text: string): boolean {
  return text.trimStart().startsWith("/");
}

// The command's name as typed: the first word, lower case, without its slash.
export function typedName(text: string): string {
  const word = text.trimStart().split(/\s/, 1)[0] ?? "";
  return word.replace(/^\//, "").toLowerCase();
}

// A bare `/` matches every command.
export function commandChips(text: string, commands: readonly Command[]): readonly Command[] {
  const name = typedName(text);
  return commands.filter((command) => command.name.startsWith(name));
}

export type CommandMatch =
  | { readonly kind: "run"; readonly command: Command }
  | { readonly kind: "unknown" };

// An exact name wins. Otherwise a prefix runs its command only when no other command shares it:
// `/wh` runs `/whoami`.
export function matchCommand(text: string, commands: readonly Command[]): CommandMatch {
  const name = typedName(text);
  const exact = commands.find((command) => command.name === name);
  if (exact !== undefined) return { kind: "run", command: exact };
  const prefixed = commands.filter((command) => command.name.startsWith(name));
  const only = prefixed[0];
  if (name.length > 0 && prefixed.length === 1 && only !== undefined) {
    return { kind: "run", command: only };
  }
  return { kind: "unknown" };
}

export type Submission =
  | { readonly kind: "empty" }
  | { readonly kind: "command"; readonly match: CommandMatch }
  | { readonly kind: "question"; readonly prompt: string };

export function readSubmission(text: string, commands: readonly Command[]): Submission {
  const prompt = text.trim();
  if (prompt.length === 0) return { kind: "empty" };
  if (isCommandText(prompt)) return { kind: "command", match: matchCommand(prompt, commands) };
  return { kind: "question", prompt };
}

// A suggested question as the ask box needs it: its text, and the query that plays its run.
export type KnownQuestion = { readonly id: string; readonly text: string };

// Case, spacing, the kind of apostrophe and the end mark do not make another question.
function sameWords(text: string): string {
  return normalise(text)
    .replaceAll("’", "'")
    .replace(/[\s?.!]+$/u, "");
}

// The query whose question the visitor typed, or null. It has a run to play already, so it needs no
// live answer.
export function knownQuestion(prompt: string, questions: readonly KnownQuestion[]): string | null {
  const typed = sameWords(prompt);
  return questions.find((question) => sameWords(question.text) === typed)?.id ?? null;
}

export function runInProgress(status: RunStatus): boolean {
  return status === "running" || status === "awaiting-approval";
}

// A key press that may focus the ask box. Shift is not checked, because `/` is Shift+7 on many
// keyboard layouts, German among them.
export type SlashKey = {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly defaultPrevented: boolean;
  readonly isComposing: boolean;
};

export function focusesAsk(event: SlashKey, inTextField: boolean): boolean {
  if (event.key !== "/" || event.defaultPrevented || event.isComposing || inTextField) return false;
  return !event.ctrlKey && !event.metaKey && !event.altKey;
}

export function withSlash(value: string): string {
  return isCommandText(value) ? value : `/${value}`;
}

// Whether the ask box takes live questions. In a test build the page's `?live=on` or `?live=off`
// overrides the config; every other build ignores the address.
export function liveModeOn(livePrompts: boolean, testSwitch: boolean, search: string): boolean {
  if (testSwitch) {
    const live = new URLSearchParams(search).get("live");
    if (live === "on") return true;
    if (live === "off") return false;
  }
  return livePrompts;
}

// Every notice goes when the box changes. `lasts` says what else ends it: nothing (`box`), a newer
// run (`run`), or the end of the live question in flight (`question`).
export type AskNotice = { readonly text: string; readonly lasts: "box" | "run" | "question" };

export type AskWords = Pick<Ui["ask"], "liveOff" | "live">;

// A wait longer than this reads as "later": the daily limit can be most of a day away.
const NAMED_WAIT_MAX_SEC = 3600;

// Rounded up, so the box never says to try again sooner than the server allows.
export function retryMinutes(seconds: number): number {
  return Math.max(1, Math.ceil(seconds / 60));
}

// The config's words, then the HTTP status and the field a refusal named.
function withStatus(words: string, status: number | null, field: string | undefined): string {
  const said = [status === null ? null : `HTTP ${status}`, field ?? null].filter(
    (part) => part !== null,
  );
  return said.length === 0 ? `${words}.` : `${words} (${said.join(", ")}).`;
}

// The notice for the outcome of a live question, or null when there is nothing to say.
export function liveNotice(play: LivePlay, words: AskWords): AskNotice | null {
  const live = words.live;
  const notice = (text: string): AskNotice => ({ text, lasts: "box" });
  switch (play.kind) {
    case "cancelled":
      return null;
    case "busy":
      return { text: live.busy, lasts: "question" };
    case "played":
      return play.dropped > 0
        ? { text: live.dropped.replace("{count}", String(play.dropped)), lasts: "run" }
        : null;
    case "refused": {
      const { refusal, status, retryAfterSec } = play;
      if (refusal === null) {
        return notice(
          status === null ? live.unreachable : withStatus(live.unreadable, status, undefined),
        );
      }
      switch (refusal.error) {
        case "live-off":
          return notice(words.liveOff);
        case "resting":
          return notice(live.resting);
        case "rate-limited":
          return notice(
            retryAfterSec === null || retryAfterSec > NAMED_WAIT_MAX_SEC
              ? live.rateLimitedLater
              : live.rateLimited.replace("{minutes}", String(retryMinutes(retryAfterSec))),
          );
        case "bad-json":
        case "bad-request":
          return notice(withStatus(live.refused, status, refusal.field));
      }
    }
  }
}

// A refusal answers the question that was asked, so it is dropped if the box holds other text by
// the time it arrives. The other notices do not depend on the box's text.
export function settledNotice(
  play: LivePlay,
  words: AskWords,
  prompt: string,
  box: string,
): AskNotice | null {
  const next = liveNotice(play, words);
  if (next === null || next.lasts !== "box") return next;
  return box.trim() === prompt ? next : null;
}
