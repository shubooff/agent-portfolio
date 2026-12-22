import { afterEach, describe, expect, it, vi } from "vitest";
import { playLive } from "@/lib/agent/live-source";
import { costTable, createPacer } from "@/lib/replay/pacer";
import { displayMs, measuredAt, readingAt, type StageClock } from "@/lib/replay/stage";
import { displayTimes } from "@/lib/run/display";
import { createStage, type StageTime } from "@/lib/replay/stage-store";
import { bySeq, lanes } from "@/lib/run/lanes";
import { createRunStore } from "@/lib/run/run-store";
import { atStage } from "@/lib/run/timeline";
import type { AgentEvent } from "@/lib/schema";
import { type Draft, fitRun, sequence } from "./helpers/runs";

// The meta line's clock never runs backwards while a live run plays in bursts, and never passes an
// event that is received but not yet released. The run goes through the page's own pieces on fake
// timers.

type Arrival = { readonly at: number; readonly event: AgentEvent };

const FRAME_MS = 16;
const SAMPLE_MS = 4;

function strip(event: AgentEvent): Draft {
  const { seq: _seq, ...rest } = event;
  return rest as Draft;
}

// One tool step, then an answer step of eleven text deltas, built from the main run's events so
// every one parses.
function storyShapedRun(): AgentEvent[] {
  const fit = fitRun();
  const of = (seq: number): AgentEvent => {
    const event = fit[seq];
    if (event === undefined) throw new Error(`fit-run has no event ${seq}`);
    return event;
  };
  const at = (event: AgentEvent, atMs: number): Draft => ({ ...strip(event), atMs }) as Draft;
  const drafts: Draft[] = [
    at(of(0), 0),
    at(of(1), 0),
    at(of(2), 0),
    at(of(3), 1201),
    at(of(5), 1417),
    at(of(8), 1419),
    at(of(19), 1419),
    at(of(11), 1421),
    { ...at(of(12), 3115) },
    ...Array.from({ length: 11 }, (_, index) => at(of(13), 3116 + index)),
    { ...(at(of(22), 3127) as Draft & { step: number }), step: 2 } as Draft,
    at(of(23), 3128),
  ];
  const finish = of(24);
  if (finish.type !== "run-finish") throw new Error("fit-run's last event is its run-finish");
  drafts.push({ ...strip(finish), atMs: 3128, totalMs: 3128 } as Draft);
  return sequence(drafts);
}

// Scales every time by `slow` and holds each event until the next step boundary, as a slower
// model's stream does. `lag(i)` delays the i-th burst, as a buffering transport does. A burst never
// lands before the one ahead of it.
function bursts(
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
    const event =
      original.type === "run-start"
        ? { ...original, atMs, mode: "live" as const, runId: "live-1" }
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

type Sample = {
  readonly t: number;
  readonly shown: number;
  readonly counted: number;
  readonly pendingMs: number | null;
};

// Plays the arrivals as the page plays a live run, and reads the meta line's time every few ms.
async function playArrivals(arrivals: readonly Arrival[]): Promise<readonly Sample[]> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(0);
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

  const arrived = new Set<number>();
  const released = new Set<number>();
  // The run store hands the answer channel's events to the accumulator, and the timeline merges
  // them back, as `useLanes()` does.
  const answer: AgentEvent[] = [];
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const last = arrivals.at(-1)?.at ?? 0;
      const times = [...new Set(arrivals.map((arrival) => arrival.at))];
      for (const at of times) {
        setTimeout(() => {
          for (const arrival of arrivals.filter((one) => one.at === at)) {
            arrived.add(arrival.event.seq);
            controller.enqueue(encoder.encode(`${JSON.stringify(arrival.event)}\n`));
          }
          if (at === last) controller.close();
        }, at);
      }
    },
  });

  const store = createRunStore();
  const stage = createStage(time);
  stage.begin(true);
  let done = false;
  const played = playLive(body, {
    apply: (event) => {
      released.add(event.seq);
      if (event.type === "text-delta" || event.type === "block") answer.push(event);
      store.getState().apply(event);
    },
    pacer: createPacer({ costs: costTable({ layout: "desktop", reducedMotion: false }) }),
    onClock: stage.run,
    now,
  }).then((outcome) => {
    done = true;
    return outcome;
  });

  const samples: Sample[] = [];
  // The clock never passes a pending event's display time.
  const all = arrivals.map((arrival) => arrival.event);
  const times = displayTimes(all);
  const msOf = new Map(all.map((event, index) => [event.seq, times[index] ?? event.atMs]));
  for (let t = 0; !done && t < 120_000; t += SAMPLE_MS) {
    await vi.advanceTimersByTimeAsync(SAMPLE_MS);
    const run = store.getState().run;
    if (run.status !== "running") continue;
    const timeline = lanes(bySeq(run.events, answer));
    const snapshot = stage.snapshot();
    const clock = snapshot.clock;
    const ms = clock === null ? null : displayMs(timeline.nowMs, clock, snapshot.ms);
    const staged = atStage(
      timeline,
      clock === null || ms === null ? null : { ms, atMs: measuredAt(clock, ms) },
    );
    const pending = [...arrived]
      .filter((seq) => !released.has(seq))
      .map((seq) => msOf.get(seq) ?? Number.POSITIVE_INFINITY);
    samples.push({
      t: now(),
      shown: staged.nowMs,
      counted: staged.nowAtMs,
      pendingMs: pending.length === 0 ? null : Math.min(...pending),
    });
  }
  expect(await played).toEqual({ outcome: "ended", dropped: 0 });
  return samples;
}

function backwards(samples: readonly Sample[]): string[] {
  const out: string[] = [];
  for (let index = 1; index < samples.length; index += 1) {
    const before = samples[index - 1];
    const sample = samples[index];
    if (before === undefined || sample === undefined) continue;
    if (sample.shown < before.shown) out.push(`${sample.t}: ${before.shown} -> ${sample.shown}`);
    if (sample.counted < before.counted) {
      out.push(`${sample.t}: measured ${before.counted} -> ${sample.counted}`);
    }
  }
  return out;
}

// While an event is received and not released, the clock may only hold what it already showed.
function advancesPastPending(samples: readonly Sample[]): string[] {
  const out: string[] = [];
  for (let index = 1; index < samples.length; index += 1) {
    const before = samples[index - 1];
    const sample = samples[index];
    if (before === undefined || sample === undefined || sample.pendingMs === null) continue;
    if (sample.shown > sample.pendingMs && sample.shown > before.shown) {
      out.push(`${sample.t}: ${before.shown} -> ${sample.shown} past ${sample.pendingMs}`);
    }
  }
  return out;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the stage clock of a live run in bursts", () => {
  const cases: readonly { name: string; arrivals: () => Arrival[] }[] = [
    { name: "the story's shape, three times slower", arrivals: () => bursts(storyShapedRun(), 3) },
    { name: "the main run, three times slower", arrivals: () => bursts(fitRun(), 3) },
    {
      name: "the story's shape with a transport that buffers some bursts",
      arrivals: () => bursts(storyShapedRun(), 3, (burst) => [0, 0, 250, 40, 600, 0][burst] ?? 90),
    },
    {
      name: "the main run with a transport that buffers some bursts",
      arrivals: () => bursts(fitRun(), 2, (burst) => [0, 300, 0, 700, 20, 0, 450][burst] ?? 60),
    },
  ];

  for (const { name, arrivals } of cases) {
    it(`never moves the meta line back: ${name}`, async () => {
      const samples = await playArrivals(arrivals());
      // The run was sampled while it played, and the time moved between events.
      expect(samples.length).toBeGreaterThan(100);
      expect(new Set(samples.map((sample) => sample.shown)).size).toBeGreaterThan(20);
      expect(backwards(samples)).toEqual([]);
      expect(advancesPastPending(samples)).toEqual([]);
    });
  }

  it("shows a clock armed again for the same events at its own time, not its start", () => {
    // The live path arms the same clock again when the next event arrives. The reading must
    // continue from the frame before, not fall back to the clock's start.
    const clock: StageClock = {
      fromMs: 3600,
      toMs: 4248,
      fromAtMs: 3600,
      toAtMs: 4248,
      waitMs: 1000,
      startedAt: 3750,
    };
    const before = readingAt(clock, 4250, null);
    expect(before).toBe(3924);
    expect(readingAt({ ...clock }, 4263, before)).toBe(3932);
    expect(readingAt(clock, 4000, 3924)).toBe(3924);
    expect(readingAt(clock, 9000, 3924)).toBe(4248);
  });
});
