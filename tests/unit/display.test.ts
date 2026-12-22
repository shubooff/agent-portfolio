import { describe, expect, it } from "vitest";
import {
  costTable,
  createPacer,
  createSchedule,
  GAP_CAP_MS,
  type Release,
} from "@/lib/replay/pacer";
import { displayTimes, MIN_SPAN_MS, measuredBetween } from "@/lib/run/display";
import type { AgentEvent } from "@/lib/schema";
import { contactRun, fitRun, mcpRun, refusedRun, toolErrorRun } from "./helpers/runs";
import { realRuns } from "./helpers/real-runs";

// Display time is the playback's own clock: an event's display time is the sum of the pacer's waits
// before it. It advances one for one with the wall time the stage spends, and the timeline draws
// its bars on it.

const RUNS: readonly (readonly [string, readonly AgentEvent[]])[] = [
  ["fit", fitRun()],
  ["refused", refusedRun()],
  ["tool-error", toolErrorRun()],
  ["mcp", mcpRun()],
  ["contact", contactRun()],
  ...realRuns(),
];

const LAYOUTS = [
  { layout: "desktop", reducedMotion: false },
  { layout: "tablet", reducedMotion: false },
  { layout: "phone", reducedMotion: false },
  { layout: "desktop", reducedMotion: true },
] as const;

// The span each event ends, by index: the gate, the context, a tool call.
function spanStart(events: readonly AgentEvent[], index: number): number | null {
  const event = events[index];
  if (event === undefined) return null;
  const find = (test: (one: AgentEvent) => boolean): number => events.findIndex(test);
  if (event.type === "gate-result") return find((one) => one.type === "run-start");
  if (event.type === "context-ready") return find((one) => one.type === "gate-result");
  if (
    event.type === "tool-result" ||
    event.type === "tool-error" ||
    event.type === "approval-request"
  ) {
    return find((one) => one.type === "tool-call" && one.callId === event.callId);
  }
  return null;
}

describe("display time", () => {
  it("is the pacer's waits summed, at every width and motion setting", () => {
    for (const pacing of LAYOUTS) {
      for (const [name, events] of RUNS) {
        const times = displayTimes(events, pacing);
        const pacer = createPacer({ costs: costTable(pacing) });
        let shown = 0;
        events.forEach((event, index) => {
          shown += pacer.next(event);
          expect(times[index], `${name} ${pacing.layout} ${index}`).toBe(shown);
        });
      }
    }
  });

  it("plays the gate, the context and every tool call at least 520 ms", () => {
    expect(MIN_SPAN_MS).toBe(520);
    for (const pacing of LAYOUTS) {
      for (const [name, events] of RUNS) {
        const times = displayTimes(events, pacing);
        events.forEach((_, index) => {
          const start = spanStart(events, index);
          if (start === null || start === -1) return;
          expect(
            (times[index] ?? 0) - (times[start] ?? 0),
            `${name} ${index}`,
          ).toBeGreaterThanOrEqual(MIN_SPAN_MS);
        });
      }
    }
  });

  it("each wait is the longest of the cost, the capped gap, the hold and the span's minimum", () => {
    // Under reduced motion there is no cost and no hold: the capped measured gap, or the minimum.
    const pacing = { layout: "desktop", reducedMotion: true } as const;
    for (const [name, events] of RUNS) {
      const times = displayTimes(events, pacing);
      events.forEach((event, index) => {
        const previous = events[index - 1];
        if (previous === undefined) {
          expect(times[0]).toBe(0);
          return;
        }
        const gap = Math.max(0, Math.min(event.atMs - previous.atMs, GAP_CAP_MS));
        const start = spanStart(events, index);
        const span =
          start === null || start === -1
            ? 0
            : (times[start] ?? 0) + MIN_SPAN_MS - (times[index - 1] ?? 0);
        expect((times[index] ?? 0) - (times[index - 1] ?? 0), `${name} ${index}`).toBe(
          Math.max(gap, span),
        );
      });
    }
  });

  it("never reorders two events", () => {
    for (const [name, events] of RUNS) {
      const times = displayTimes(events);
      times.forEach((ms, index) => {
        if (index > 0) expect(ms, `${name} ${index}`).toBeGreaterThanOrEqual(times[index - 1] ?? 0);
      });
    }
  });

  it("the incremental schedule and the whole list agree, and a reset starts over", () => {
    const events = fitRun();
    const schedule = createSchedule();
    const first = events.map((event) => schedule.next(event).ms);
    expect(first).toEqual(displayTimes(events));
    schedule.reset();
    expect(events.map((event) => schedule.next(event).ms)).toEqual(first);
  });

  it("the pacer's releases are on display time and carry the measured times", () => {
    const events = fitRun();
    const releases: Release[] = [];
    const pacer = createPacer({
      costs: costTable({ layout: "desktop", reducedMotion: false }),
      onSchedule: (release) => releases.push(release),
    });
    for (const event of events) pacer.next(event);
    const times = displayTimes(events);
    releases.forEach((release, index) => {
      expect(release).toEqual({
        fromMs: times[index],
        toMs: times[index + 1],
        fromAtMs: events[index]?.atMs,
        toAtMs: events[index + 1]?.atMs,
        // Speed 1: the stage clock runs the display gap over exactly as much wall time.
        waitMs: (times[index + 1] ?? 0) - (times[index] ?? 0),
      });
    });
  });

  it("measured time between two events is linear in display time and never outside them", () => {
    const from = { ms: 1000, atMs: 10 };
    const to = { ms: 1520, atMs: 30 };
    expect(measuredBetween(from, to, 1000)).toBe(10);
    expect(measuredBetween(from, to, 1260)).toBe(20);
    expect(measuredBetween(from, to, 1520)).toBe(30);
    expect(measuredBetween(from, to, 900)).toBe(10);
    expect(measuredBetween(from, to, 2000)).toBe(30);
    expect(measuredBetween(from, { ms: 1000, atMs: 12 }, 1000)).toBe(12);
  });
});
