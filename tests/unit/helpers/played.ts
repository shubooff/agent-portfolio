import { readFileSync } from "node:fs";
import { vi } from "vitest";
import { playLive } from "../../../src/lib/agent/live-source";
import { costTable, createPacer } from "../../../src/lib/replay/pacer";
import {
  displayMs,
  measuredAt,
  readingAt,
  type StageClock,
  towardClock,
} from "../../../src/lib/replay/stage";
import { createStage, type StageTime } from "../../../src/lib/replay/stage-store";
import { bySeq, lanes, type Timeline } from "../../../src/lib/run/lanes";
import { displayTimes } from "../../../src/lib/run/display";
import { atStage } from "../../../src/lib/run/timeline";
import { type AgentEvent, AgentEventSchema } from "../../../src/lib/schema";
import { split } from "./real-runs";

// A run as the page plays it, sampled every few milliseconds: what the timeline draws at each
// sample, through the page's own pieces. Nothing reads the wall clock: a replay is computed from
// the pacer's waits, a live run plays on fake timers.

export type Arrival = { readonly at: number; readonly event: AgentEvent };

export type Sample = {
  // The page's time, in real milliseconds since the run started.
  readonly t: number;
  // How many events are released.
  readonly released: number;
  // The stage clock running at that moment, as a key (null with none): a stretch of one clock moves
  // the shown time at one speed.
  readonly clock: string | null;
  // The timeline as the island draws it at that moment: at the stage clock's time.
  readonly timeline: Timeline;
};

const FRAME_MS = 16;
export const SAMPLE_MS = 4;

// The timeline as the island draws it (`RunTimeline`): `lanes()` over both channels, at the stage
// clock's display time and the measured time at it.
function timelineOf(
  events: readonly AgentEvent[],
  clock: StageClock | null,
  shown: number | null,
): Timeline {
  const { run, answer } = split(events);
  const timeline = lanes(bySeq(run, answer));
  if (clock === null) return timeline;
  const ms = displayMs(timeline.nowMs, clock, shown);
  return atStage(timeline, { ms, atMs: measuredAt(clock, ms) });
}

// A paced replay at the desktop width: each event is released after the pacer's wait while the
// stage clock runs toward it, read every `SAMPLE_MS` and never moving back, as the stage's frame
// loop reads it.
export function replaySamples(events: readonly AgentEvent[]): readonly Sample[] {
  let at = 0;
  const scheduled: { clock: StageClock | null } = { clock: null };
  const pacer = createPacer({
    costs: costTable({ layout: "desktop", reducedMotion: false }),
    onSchedule: (release) => {
      scheduled.clock = towardClock(release, at);
    },
  });
  const releases: { at: number; clock: StageClock | null }[] = [];
  for (const event of events) {
    scheduled.clock = null;
    const wait = pacer.next(event);
    at += wait;
    releases.push({ at, clock: scheduled.clock });
  }
  const samples: Sample[] = [];
  let shown: number | null = null;
  const end = releases.at(-1)?.at ?? 0;
  for (let t = 0; t <= end + SAMPLE_MS; t += SAMPLE_MS) {
    const released = releases.filter((release) => release.at <= t).length;
    const next = releases[released];
    const clock = next?.clock ?? null;
    if (clock !== null) shown = readingAt(clock, t, shown);
    samples.push({
      t,
      released,
      clock: clock === null ? null : JSON.stringify(clock),
      timeline: timelineOf(events.slice(0, released), clock, shown),
    });
  }
  return samples;
}

// Each event's display time, keyed by its `seq`, as `lanes()` places it.
export function displayBySeq(events: readonly AgentEvent[]): ReadonlyMap<number, number> {
  const times = displayTimes(events);
  return new Map(events.map((event, index) => [event.seq, times[index] ?? event.atMs]));
}

// A live run (`playLive`): the arrivals land on their schedule, the pacer, the stage (its frames
// every 16 ms) and the island's `displayMs()` do the rest.
export async function liveSamples(arrivals: readonly Arrival[]): Promise<readonly Sample[]> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(0);
  try {
    const now = (): number => Date.now();
    const frames = new Map<number, ReturnType<typeof setTimeout>>();
    let handles = 0;
    const time: StageTime = {
      now,
      requestFrame: (callback) => {
        handles += 1;
        const handle = handles;
        frames.set(
          handle,
          setTimeout(() => {
            frames.delete(handle);
            callback(now());
          }, FRAME_MS),
        );
        return handle;
      },
      cancelFrame: (handle) => {
        clearTimeout(frames.get(handle));
        frames.delete(handle);
      },
    };
    const released: AgentEvent[] = [];
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const last = arrivals.at(-1)?.at ?? 0;
        const times = [...new Set(arrivals.map((arrival) => arrival.at))];
        for (const at of times) {
          setTimeout(() => {
            for (const arrival of arrivals.filter((one) => one.at === at)) {
              controller.enqueue(encoder.encode(`${JSON.stringify(arrival.event)}\n`));
            }
            if (at === last) controller.close();
          }, at);
        }
      },
    });
    const stage = createStage(time);
    stage.begin(true);
    let done = false;
    const played = playLive(body, {
      apply: (event) => {
        released.push(event);
      },
      pacer: createPacer({ costs: costTable({ layout: "desktop", reducedMotion: false }) }),
      onClock: stage.run,
      now,
    }).then((outcome) => {
      done = true;
      return outcome;
    });
    const samples: Sample[] = [];
    for (let t = 0; !done && t < 120_000; t += SAMPLE_MS) {
      await vi.advanceTimersByTimeAsync(SAMPLE_MS);
      if (released.length === 0) continue;
      const snapshot = stage.snapshot();
      samples.push({
        t: now(),
        released: released.length,
        clock: snapshot.clock === null ? null : JSON.stringify(snapshot.clock),
        timeline: timelineOf([...released], snapshot.clock, snapshot.ms),
      });
    }
    const outcome = await played;
    if (outcome.outcome !== "ended") throw new Error(`the live run ${outcome.outcome}`);
    return samples;
  } finally {
    vi.useRealTimers();
  }
}

// The captured live response: each line at the moment the browser read it.
export function fitStreamArrivals(): readonly Arrival[] {
  const capture = JSON.parse(
    readFileSync(new URL("../../fixtures/live/fit-stream.json", import.meta.url), "utf8"),
  ) as { readonly arrivals: readonly { readonly at: number; readonly line: string }[] };
  return capture.arrivals.flatMap(({ at, line }) => {
    const parsed = AgentEventSchema.safeParse(JSON.parse(line));
    return parsed.success ? [{ at, event: parsed.data }] : [];
  });
}

// `live-presentation.spec.ts`'s slower model: every time scaled by `slow`, and each event held
// until the next step boundary arrives; `lag(i)` delays the i-th burst past its boundary's time, as
// a buffering transport does.
export function bursts(
  events: readonly AgentEvent[],
  slow: number,
  lag: (burst: number) => number = () => 0,
): Arrival[] {
  const boundary = new Set(["context-ready", "step-start", "step-finish", "run-finish"]);
  const out: Arrival[] = [];
  let held: AgentEvent[] = [];
  let burst = 0;
  let landed = 0;
  for (const original of events) {
    const atMs = Math.round(original.atMs * slow);
    const event: AgentEvent =
      original.type === "run-start"
        ? { ...original, atMs, mode: "live", runId: "live-1", queryId: null }
        : original.type === "run-finish"
          ? { ...original, atMs, totalMs: atMs }
          : { ...original, atMs };
    held.push(event);
    if (!boundary.has(event.type)) continue;
    const when = Math.max(landed, atMs + lag(burst));
    landed = when;
    for (const one of held) out.push({ at: when, event: one });
    held = [];
    burst += 1;
  }
  return out;
}
