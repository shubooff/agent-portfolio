import { describe, expect, it } from "vitest";
import { bySeq, lanes, liveAxisMs } from "@/lib/run/lanes";
import { reduceAll } from "@/lib/run/reducer";
import { initialState } from "@/lib/run/state";
import { atStage, drawTimeline } from "@/lib/run/timeline";
import { costTable, createPacer, type Release } from "@/lib/replay/pacer";
import {
  advance,
  displayMs,
  measuredAt,
  readingAt,
  retarget,
  settledAt,
  type StageClock,
  shownText,
  stageMsAt,
  towardClock,
  type Typing,
} from "@/lib/replay/stage";
import type { AgentEvent } from "@/lib/schema";
import { fitRun, indexOf } from "./helpers/runs";

// The clock is checked against the pacer's own releases over the main run, so showing a time past
// the next event's fails here.

const desktop = costTable({ layout: "desktop", reducedMotion: false });

// A release on display time whose measured times are the display times less `shift`.
function release(fromMs: number, toMs: number, waitMs: number, shift = 0): Release {
  return { fromMs, toMs, fromAtMs: fromMs - shift, toAtMs: toMs - shift, waitMs };
}

function releasesOf(run: readonly AgentEvent[]): readonly Release[] {
  const releases: Release[] = [];
  const pacer = createPacer({ costs: desktop, onSchedule: (release) => releases.push(release) });
  for (const event of run) pacer.next(event);
  return releases;
}

describe("the stage clock", () => {
  it("has no clock for a wait of nothing or a next event no later than the last", () => {
    expect(towardClock(release(0, 100, 0), 0)).toBeNull();
    expect(towardClock(release(100, 100, 300), 0)).toBeNull();
    expect(towardClock(release(200, 100, 300), 0)).toBeNull();
  });

  it("moves linearly from the last event to the next over the wait, and stops there", () => {
    const clock = towardClock(release(1200, 2050, 1000), 5000);
    expect(clock).not.toBeNull();
    if (clock === null) return;
    expect(stageMsAt(clock, 4000)).toBe(1200);
    expect(stageMsAt(clock, 5000)).toBe(1200);
    expect(stageMsAt(clock, 5500)).toBe(1625);
    expect(stageMsAt(clock, 6000)).toBe(2050);
    expect(stageMsAt(clock, 60_000)).toBe(2050);
    expect(settledAt(clock, 5999)).toBe(false);
    expect(settledAt(clock, 6000)).toBe(true);
  });

  it("over every release of the main run, never shows a time past the next event's", () => {
    const releases = releasesOf(fitRun());
    expect(releases.length).toBeGreaterThan(10);
    for (const release of releases) {
      const clock = towardClock(release, 0);
      if (clock === null) continue;
      let previous = release.fromMs;
      for (let t = 0; t <= release.waitMs * 1.5; t += 7) {
        const shown = stageMsAt(clock, t);
        expect(shown).toBeLessThanOrEqual(release.toMs);
        expect(shown).toBeGreaterThanOrEqual(previous);
        expect(displayMs(release.fromMs, clock, Math.floor(shown))).toBeLessThanOrEqual(
          release.toMs,
        );
        previous = shown;
      }
    }
  });

  it("counts measured time between its events: a stretched span counts its real milliseconds", () => {
    // A tool call of 12 ms, drawn for 520 ms.
    const clock: StageClock = {
      fromMs: 2000,
      toMs: 2520,
      fromAtMs: 1600,
      toAtMs: 1612,
      waitMs: 950,
      startedAt: 0,
    };
    expect(measuredAt(clock, 2000)).toBe(1600);
    expect(measuredAt(clock, 2260)).toBe(1606);
    expect(measuredAt(clock, 2520)).toBe(1612);
    expect(measuredAt(clock, 9999)).toBe(1612);
    let previous = 0;
    for (let t = 0; t <= 1000; t += 10) {
      const counted = measuredAt(clock, stageMsAt(clock, t));
      expect(counted).toBeGreaterThanOrEqual(previous);
      previous = counted;
    }
  });

  it("shows the last released event's time when the clock is stale or absent", () => {
    const clock = towardClock(release(1200, 2050, 1000), 0);
    expect(displayMs(1200, null, null)).toBe(1200);
    // An event later than the clock's next was released: the clock is from before it.
    expect(displayMs(2400, clock, 2000)).toBe(2400);
    // A new run began at an earlier time than the clock's.
    expect(displayMs(0, clock, 1600)).toBe(0);
    // Inside the window it shows the clock, never behind the last event.
    expect(displayMs(1200, clock, 1600)).toBe(1600);
    expect(displayMs(2050, clock, 1600)).toBe(2050);
    if (clock === null) return;
    expect(readingAt(clock, 60_000, null)).toBe(2050);
    expect(displayMs(1200, clock, readingAt(clock, 60_000, 1600))).toBe(2050);
  });
});

describe("atStage()", () => {
  const running = fitRun().slice(0, indexOf(fitRun(), "step-start", 1) + 1);
  const accepted = reduceAll(initialState(), running).events;
  const timeline = lanes(bySeq(accepted, []));

  it("draws a live run's now line, axis and meta at the stage time, and leaves the model alone", () => {
    expect(timeline.live).toBe(true);
    const later = timeline.nowMs + 400;
    const staged = atStage(timeline, { ms: later, atMs: timeline.nowAtMs + 400 });
    expect(staged.nowMs).toBe(later);
    expect(staged.axisMs).toBe(liveAxisMs(later));
    expect(staged.rows).toBe(timeline.rows);
    expect(timeline.nowAtMs).toBe(running[running.length - 1]?.atMs);
    // The meta line counts measured time, not display time.
    expect(drawTimeline(staged, "idle").meta).toContain(
      `${((timeline.nowAtMs + 400) / 1000).toFixed(1)} s`,
    );
  });

  it("changes nothing with no clock, at or before the last event, or after the run", () => {
    expect(atStage(timeline, null)).toBe(timeline);
    expect(atStage(timeline, { ms: timeline.nowMs, atMs: timeline.nowAtMs })).toBe(timeline);
    expect(atStage(timeline, { ms: timeline.nowMs - 10, atMs: 0 })).toBe(timeline);
    const done = lanes(bySeq(reduceAll(initialState(), fitRun()).events, []));
    expect(done.live).toBe(false);
    expect(atStage(done, { ms: done.nowMs + 500, atMs: done.nowAtMs + 500 })).toBe(done);
  });
});

describe("typing", () => {
  const text = "Reading the fit notes before answering.";

  it("reveals one character every msPerChar, and never more than the text", () => {
    const start: Typing = { text, shown: 0 };
    expect(advance(start, 0, 0, 14).shown).toBe(0);
    expect(advance(start, 0, 14 * 5, 14).shown).toBe(5);
    expect(advance(start, 0, 14 * 5 + 13, 14).shown).toBe(5);
    expect(advance(start, 0, 1_000_000, 14).shown).toBe(text.length);
    expect(advance(start, 0, 10, 0).shown).toBe(text.length);
  });

  it("continues where it was when the text extends, and keeps only the shared part otherwise", () => {
    const partial: Typing = { text: "Reading the", shown: 9 };
    expect(retarget(partial, text)).toEqual({ text, shown: 9 });
    expect(retarget(partial, "Rewriting")).toEqual({ text: "Rewriting", shown: 2 });
    expect(retarget({ text: "", shown: 0 }, text)).toEqual({ text, shown: 0 });
  });

  it("only ever shows a beginning of the recorded text", () => {
    let typing: Typing = { text: "", shown: 0 };
    const steps = [text.slice(0, 8), text.slice(0, 20), "Reading other notes", text];
    for (const next of steps) {
      typing = retarget(typing, next);
      for (let elapsed = 0; elapsed <= 600; elapsed += 50) {
        const shown = shownText(advance(typing, typing.shown, elapsed, 14));
        expect(next.startsWith(shown)).toBe(true);
      }
      typing = advance(typing, typing.shown, 200, 14);
    }
  });

  // An emoji is two UTF-16 code units, and a lone half renders as U+FFFD, a character the model did
  // not write. Typing advances by code points.
  it("never shows half of a surrogate pair", () => {
    const astral = "a\u{1F600}b\u{1F680}";
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
    const start: Typing = { text: astral, shown: 0 };
    const shown = [0, 1, 2, 3, 4, 5].map((chars) => shownText(advance(start, 0, chars * 14, 14)));
    expect(shown).toEqual(["", "a", "a\u{1F600}", "a\u{1F600}b", astral, astral]);
    for (const part of shown) expect(lone.test(part)).toBe(false);
    expect(shownText(advance(start, 3, 14, 14))).toBe("a\u{1F600}b");
    // Two emoji with the same high half share only the "a" before them.
    const kept = retarget({ text: "a\u{1F600}", shown: 3 }, "a\u{1F601}");
    expect(kept.shown).toBe(1);
    expect(lone.test(shownText(kept))).toBe(false);
  });
});
