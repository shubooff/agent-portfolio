import type { AgentEvent, Trace } from "@/lib/schema";
import { RUN_ID_MAX } from "@/lib/schema/limits";
import {
  costTable,
  createPacer,
  type Pacer,
  type Pacing,
  type Release,
  viewportPacing,
} from "./pacer";

// Plays a trace: walks its events in order, waits before each as long as the pacer says, and hands
// it to `apply`.

export type PlayOutcome = "finished" | "cancelled" | "paused";

export type PlayerOptions = {
  readonly apply: (event: AgentEvent) => void;
  readonly signal?: AbortSignal;
  // Stop after this event index. A negative index stops before the first event.
  readonly pauseAt?: number | "last";
  // Defaults to a new pacer for each run, for the viewport and motion setting as the run starts.
  readonly pacer?: Pacer;
  // Told of each wait before it starts, so the timeline can run toward the next event. A pacer
  // passed in `pacer` carries its own.
  readonly onSchedule?: (release: Release) => void;
};

export type Player = {
  // Pass the pacing the stage was started with, so the timeline draws the same display time.
  // Defaults to the viewport's.
  readonly play: (trace: Trace, pacing?: Pacing) => Promise<PlayOutcome>;
  readonly cancel: () => void;
  // Plays the rest of the run at once, in the same order.
  readonly skip: () => void;
};

// setTimeout rather than requestAnimationFrame, so a background tab keeps playing. `hold` receives
// a function that ends the wait early, so `cancel()` leaves no timer pending.
function wait(
  ms: number,
  signal: AbortSignal | undefined,
  hold: (release: () => void) => void,
): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0 || signal?.aborted === true) {
      resolve();
      return;
    }
    const timer = setTimeout(release, ms);
    function release(): void {
      clearTimeout(timer);
      signal?.removeEventListener("abort", release);
      resolve();
    }
    signal?.addEventListener("abort", release, { once: true });
    hold(release);
  });
}

// The reducer ignores a `run-start` with the current runId, so each play adds its own number to the
// recorded id. The count is shared by every player on the page, so two players never produce the
// same id.
let plays = 0;

function takePlay(): number {
  plays += 1;
  return plays;
}

function withPlay(runId: string, play: number): string {
  const suffix = `#${play}`;
  return `${runId.slice(0, RUN_ID_MAX - suffix.length)}${suffix}`;
}

function stamp(event: AgentEvent, play: number): AgentEvent {
  if (event.type !== "run-start") return event;
  return { ...event, runId: withPlay(event.runId, play) };
}

// A runId for a trace that could not be loaded, from the same count, so it never repeats a play's.
// `base` is the query's id.
export function ownRunId(base: string): string {
  return withPlay(base, takePlay());
}

export function createPlayer(options: PlayerOptions): Player {
  // A new `play` or a `cancel` changes the token, and a run that holds an old token stops without
  // emitting anything more.
  let token = 0;
  let pending: (() => void) | null = null;
  let playing: Pacer | null = null;

  function cancel(): void {
    token += 1;
    const release = pending;
    pending = null;
    playing = null;
    release?.();
  }

  function skip(): void {
    playing?.skip();
    pending?.();
  }

  async function play(trace: Trace, chosen?: Pacing): Promise<PlayOutcome> {
    cancel();
    const mine = token;
    const number = takePlay();
    const superseded = (): boolean => token !== mine || options.signal?.aborted === true;

    const { events } = trace;
    const lastIndex = events.length - 1;
    const pauseAt = options.pauseAt ?? "last";
    const stopAfter = pauseAt === "last" ? lastIndex : Math.min(pauseAt, lastIndex);
    if (stopAfter < 0) return "paused";

    const pacing = chosen ?? viewportPacing();
    const pacer =
      options.pacer ??
      createPacer({
        costs: costTable(pacing),
        ...(options.onSchedule === undefined ? {} : { onSchedule: options.onSchedule }),
      });
    pacer.reset();
    playing = pacer;

    for (let index = 0; index <= stopAfter; index += 1) {
      const event = events[index];
      if (event === undefined) break;
      // Asked for every event, the first included, so the pacer knows the previous one.
      await wait(pacer.next(event), options.signal, (release) => {
        pending = release;
      });
      if (superseded()) return "cancelled";
      pending = null;
      options.apply(stamp(event, number));
    }

    return stopAfter >= lastIndex ? "finished" : "paused";
  }

  return { play, cancel, skip };
}
