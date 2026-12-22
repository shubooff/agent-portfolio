import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bySeq, lanes, type SegmentKind } from "@/lib/run/lanes";
import { reduceAll } from "@/lib/run/reducer";
import { initialState } from "@/lib/run/state";
import { drawTimeline } from "@/lib/run/timeline";
import { type AgentEvent, TraceSchema } from "@/lib/schema";
import { FIXTURE_NAMES, fixture } from "./helpers/runs";

// While a run plays, each prefix of it is a frame the visitor sees. An agent bar's kind may move
// forward once, from `read` to `compose`, and never back. Its key never changes: a new one would
// make React remount the bar and restart its animation.

const TRACES_DIR = path.join(import.meta.dirname, "..", "sample-site", "traces");

const RUNS: ReadonlyArray<readonly [string, readonly AgentEvent[]]> = [
  ...readdirSync(TRACES_DIR)
    .filter((file) => file.endsWith(".json"))
    .map(
      (file) =>
        [
          `traces/${file}`,
          TraceSchema.parse(JSON.parse(readFileSync(path.join(TRACES_DIR, file), "utf8"))).events,
        ] as const,
    ),
  ...FIXTURE_NAMES.map((name) => [`fixtures/${name}`, fixture(name).events] as const),
];

// As the board builds it: the reducer's accepted events and the answer channel's, in seq order.
function frame(events: readonly AgentEvent[]): ReturnType<typeof drawTimeline> {
  const answer = events.filter((event) => event.type === "text-delta" || event.type === "block");
  return drawTimeline(lanes(bySeq(reduceAll(initialState(), events).events, answer)), "idle");
}

// How far a kind is along the bar's one allowed change.
const ORDER: Partial<Record<SegmentKind, number>> = { plan: 0, read: 1, compose: 2 };

describe("the agent row over every prefix of a run", () => {
  it("covers the recorded traces and the fixtures", () => {
    expect(RUNS.filter(([name]) => name.startsWith("traces/")).length).toBeGreaterThan(0);
    expect(RUNS.length).toBeGreaterThan(FIXTURE_NAMES.length);
  });

  it.each(RUNS)("%s: a bar's kind never goes back and its key never changes", (_, events) => {
    const seen = new Map<number, { kind: SegmentKind; key: string; seq: number }>();
    for (let end = 1; end <= events.length; end += 1) {
      const agent = frame(events.slice(0, end)).rows.find((row) => row.key === "agent");
      const seq = events[end - 1]?.seq ?? -1;
      for (const [index, segment] of (agent?.segments ?? []).entries()) {
        const before = seen.get(index);
        if (before !== undefined) {
          const was = ORDER[before.kind] ?? -1;
          const is = ORDER[segment.kind] ?? -1;
          expect(
            is >= was && (before.kind !== "plan" || segment.kind === "plan"),
            `agent bar ${index}: ${before.kind} at seq ${before.seq}, ${segment.kind} at seq ${seq}`,
          ).toBe(true);
          expect(segment.key, `agent bar ${index}'s key at seq ${seq}`).toBe(before.key);
        }
        seen.set(index, { kind: segment.kind, key: segment.key, seq });
      }
    }
  });
});
