import { measuredBetween } from "@/lib/run/display";
import type { Release } from "./pacer";

// The arithmetic of playback, as pure functions: the clock between two events, and the typing of
// the model's text. The frame loops are in `stage-store.ts`.

// Runs from the last released event toward the next one over the pacer's wait, and never past it,
// so it shows no time the run has not reached. `startedAt` is on the same clock as `now` below.
export type StageClock = {
  readonly fromMs: number;
  readonly toMs: number;
  readonly fromAtMs: number;
  readonly toAtMs: number;
  readonly waitMs: number;
  readonly startedAt: number;
};

// Null when there is no time between the two events to show.
export function towardClock(release: Release, startedAt: number): StageClock | null {
  if (!(release.waitMs > 0) || !(release.toMs > release.fromMs)) return null;
  return { ...release, startedAt };
}

export function stageMsAt(clock: StageClock, now: number): number {
  const elapsed = Math.max(0, now - clock.startedAt);
  const progress = Math.min(1, elapsed / clock.waitMs);
  return clock.fromMs + (clock.toMs - clock.fromMs) * progress;
}

// The measured time at a display time: linear between the two events, so it reaches the next
// event's `atMs` just as that event is released.
export function measuredAt(clock: StageClock, ms: number): number {
  return measuredBetween(
    { ms: clock.fromMs, atMs: clock.fromAtMs },
    { ms: clock.toMs, atMs: clock.toAtMs },
    ms,
  );
}

// What the clock shows at `now`, in whole milliseconds. `shown` is what it last showed in this run,
// so a restarted clock never moves back.
export function readingAt(clock: StageClock, now: number, shown: number | null): number {
  const reading = Math.floor(stageMsAt(clock, now));
  return shown === null ? reading : Math.max(shown, reading);
}

export function settledAt(clock: StageClock, now: number): boolean {
  return now - clock.startedAt >= clock.waitMs;
}

// The display time the timeline is drawn at. A stale clock, from before the last release or from an
// earlier run, is ignored.
export function displayMs(nowMs: number, clock: StageClock | null, stageMs: number | null): number {
  if (clock === null || stageMs === null) return nowMs;
  if (nowMs < clock.fromMs || nowMs > clock.toMs) return nowMs;
  return Math.max(nowMs, stageMs);
}

// How much of a text is shown. `shown` counts UTF-16 code units, as `slice` does, but always ends
// on a whole code point: half of an emoji would render as U+FFFD.
export type Typing = { readonly text: string; readonly shown: number };

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

// Keeps only the part the new text shares with what was shown.
export function retarget(typing: Typing, text: string): Typing {
  const limit = Math.min(typing.shown, text.length);
  let common = 0;
  while (common < limit && typing.text.charCodeAt(common) === text.charCodeAt(common)) common += 1;
  // Two characters that share only their high surrogate share no character.
  if (common > 0 && isHighSurrogate(text.charCodeAt(common - 1))) common -= 1;
  return { text, shown: common };
}

// The state after `elapsedMs`, at one code point every `msPerChar`, starting from `from` code
// units.
export function advance(
  typing: Typing,
  from: number,
  elapsedMs: number,
  msPerChar: number,
): Typing {
  const { text } = typing;
  if (!(msPerChar > 0)) return { text, shown: text.length };
  const added = Math.floor(Math.max(0, elapsedMs) / msPerChar);
  let shown = Math.min(Math.max(0, from), text.length);
  for (let step = 0; step < added && shown < text.length; step += 1) {
    shown += (text.codePointAt(shown) ?? 0) > 0xffff ? 2 : 1;
  }
  return { text, shown };
}

export function shownText(typing: Typing): string {
  return typing.text.slice(0, typing.shown);
}
