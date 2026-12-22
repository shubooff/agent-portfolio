import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MIN_SPAN_MS } from "@/lib/run/display";
import { doneAxisMs, liveAxisMs, type Segment, type Timeline } from "@/lib/run/lanes";
import { type AgentEvent, TraceSchema } from "@/lib/schema";
import {
  bursts,
  fitStreamArrivals,
  liveSamples,
  replaySamples,
  type Sample,
} from "./helpers/played";
import { realRuns, traceFiles } from "./helpers/real-runs";
import { contactRun, fitRun, mcpRun, refusedRun, toolErrorRun } from "./helpers/runs";

// The lanes played as the page plays them, sampled every 4 ms: replays through the pacer and the
// stage clock, live runs through `playLive()` on fake timers.

const EPSILON = 1e-6;

function trace(file: string): readonly AgentEvent[] {
  return TraceSchema.parse(
    JSON.parse(readFileSync(new URL(`../sample-site/traces/${file}`, import.meta.url), "utf8")),
  ).events;
}

const REPLAYS: readonly (readonly [string, readonly AgentEvent[]])[] = [
  ...realRuns(),
  ["fit-run (boards)", fitRun()],
  ["mcp-run (boards)", mcpRun()],
  ["tool-error-run", toolErrorRun()],
  ["contact-run", contactRun()],
  ["refused-run", refusedRun()],
];

const STORY = traceFiles().includes("story.json") ? trace("story.json") : null;

type Played = { readonly name: string; readonly samples: () => Promise<readonly Sample[]> };

const PLAYED: readonly Played[] = [
  ...REPLAYS.map(([name, events]) => ({
    name: `${name}, replayed`,
    samples: async () => replaySamples(events),
  })),
  { name: "the captured live stream", samples: () => liveSamples(fitStreamArrivals()) },
  {
    name: "the main run live in bursts, 3× slower",
    samples: () => liveSamples(bursts(fitRun(), 3)),
  },
  {
    name: "the main run live in bursts through a buffering transport",
    samples: () => liveSamples(bursts(fitRun(), 2, (n) => [0, 300, 0, 700, 20, 0, 450][n] ?? 60)),
  },
  ...(STORY === null
    ? []
    : [
        {
          name: "story.json live in bursts, 3× slower (live-presentation.spec)",
          samples: () => liveSamples(bursts(STORY, 3)),
        },
      ]),
];

// Keyed by row and index, not kind, because a read becomes a compose in place.
function placed(timeline: Timeline): ReadonlyMap<string, Segment> {
  return new Map(
    timeline.rows.flatMap((row) =>
      row.segments.map((segment, index) => [`${row.key}/${index}`, segment] as const),
    ),
  );
}

function drawnEnd(segment: Segment, timeline: Timeline): number {
  return segment.endMs ?? timeline.nowMs;
}

// Display time is the sum of the pacer's waits, so no open bar holds still while the run plays.
describe.each(REPLAYS)("%s, replayed: display time is the stage's wall time", (_, events) => {
  it("at every wait the shown time and each open bar's end advance by the wall time elapsed", () => {
    const samples = replaySamples(events);
    let waits = 0;
    for (const [index, sample] of samples.entries()) {
      const before = samples[index - 1];
      if (before === undefined || !sample.timeline.live || !before.timeline.live) continue;
      const elapsed = sample.t - before.t;
      // The clock reads whole milliseconds, so a step is within 1 ms of the wall time.
      expect(Math.abs(sample.timeline.nowMs - sample.t), `t ${sample.t}`).toBeLessThanOrEqual(1);
      expect(
        Math.abs(sample.timeline.nowMs - before.timeline.nowMs - elapsed),
        `t ${sample.t}`,
      ).toBeLessThanOrEqual(1);
      const was = placed(before.timeline);
      for (const [key, segment] of placed(sample.timeline)) {
        const prior = was.get(key);
        if (prior === undefined || prior.endMs !== null || segment.endMs !== null) continue;
        waits += 1;
        const grew = drawnEnd(segment, sample.timeline) - drawnEnd(prior, before.timeline);
        expect(grew, `${key} at ${sample.t}`).toBeGreaterThan(0);
        expect(Math.abs(grew - elapsed), `${key} at ${sample.t}`).toBeLessThanOrEqual(1);
      }
    }
    expect(waits).toBeGreaterThan(0);
  });
});

describe.each(PLAYED)("$name", ({ samples: play }) => {
  it("the axis only zooms out while live, is liveAxisMs() of the shown time, and fits once done", async () => {
    const samples = await play();
    let previous: number | null = null;
    for (const sample of samples) {
      const { timeline } = sample;
      if (!timeline.live) continue;
      expect(timeline.axisMs).toBeCloseTo(liveAxisMs(timeline.nowMs), 9);
      if (previous !== null) expect(timeline.axisMs).toBeGreaterThanOrEqual(previous - EPSILON);
      previous = timeline.axisMs;
    }
    const last = samples.at(-1)?.timeline;
    expect(last?.live).toBe(false);
    if (last !== undefined && last.totalMs !== null) {
      expect(last.axisMs).toBe(doneAxisMs(last.totalMs + (last.nowMs - last.nowAtMs)));
    }
  });

  it("the shown time and the meta line's measured time never move back", async () => {
    const samples = await play();
    for (const [index, sample] of samples.entries()) {
      const before = samples[index - 1]?.timeline;
      if (before === undefined || !sample.timeline.live) continue;
      expect(sample.timeline.nowMs, `t ${sample.t}`).toBeGreaterThanOrEqual(before.nowMs);
      expect(sample.timeline.nowAtMs, `t ${sample.t}`).toBeGreaterThanOrEqual(before.nowAtMs);
    }
  });

  it("nothing jumps back: every bar keeps its start, only grows, and ends where it was drawn", async () => {
    const samples = await play();
    const seen = new Map<string, { start: number; end: number; open: boolean }>();
    for (const sample of samples) {
      for (const [key, segment] of placed(sample.timeline)) {
        const end = drawnEnd(segment, sample.timeline);
        const was = seen.get(key);
        if (was === undefined) {
          // A bar appears open at the shown time, never late at its full length.
          if (sample.timeline.live) {
            expect(segment.endMs, `${key} at ${sample.t}`).toBeNull();
            expect(end - segment.startMs, `${key} at ${sample.t}`).toBeLessThanOrEqual(MIN_SPAN_MS);
          }
        } else {
          expect(segment.startMs, `${key} at ${sample.t}`).toBe(was.start);
          expect(end, `${key} at ${sample.t}`).toBeGreaterThanOrEqual(was.end - EPSILON);
          if (!was.open) expect(end, `${key} at ${sample.t}`).toBe(was.end);
        }
        seen.set(key, { start: segment.startMs, end, open: segment.endMs === null });
      }
    }
  });

  it("the plan grows from context-ready, and short spans are at least 520 ms of display", async () => {
    const samples = await play();
    const last = samples.at(-1)?.timeline;
    const ready = last?.ticks.find((tick) => tick.type === "context-ready");
    const plan = last?.rows.find((row) => row.key === "agent")?.segments[0];
    if (ready !== undefined && plan !== undefined) {
      expect(plan).toMatchObject({ kind: "plan", startMs: ready.ms, startAtMs: ready.atMs });
      // Released with context-ready, before step 1 starts: open, at its start.
      const first = samples.find((sample) =>
        sample.timeline.rows.some((row) => row.key === "agent"),
      );
      expect(first?.timeline.ticks.at(-1)?.type).toBe("context-ready");
    }
    for (const row of last?.rows ?? []) {
      for (const segment of row.segments) {
        if (segment.endMs === null) continue;
        const short = ["gate", "context", "tool", "hitl"].includes(segment.kind);
        if (short) {
          expect(segment.endMs - segment.startMs, segment.label).toBeGreaterThanOrEqual(
            MIN_SPAN_MS,
          );
        }
        // The words are measured time, never display time, where a span was stretched.
        expect(segment.endAtMs).not.toBeNull();
      }
    }
  });
});
