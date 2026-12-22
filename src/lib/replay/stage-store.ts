"use client";

import {
  createContext,
  createElement,
  type ReactNode,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { tokens } from "@/lib/motion/tokens";
import { DEFAULT_PACING, type Pacing, type Release } from "./pacer";
import {
  advance,
  readingAt,
  retarget,
  settledAt,
  type StageClock,
  shownText,
  towardClock,
  type Typing,
} from "./stage";

// The playback clock and the typing effect. This is presentation only: it is not run state and
// never reaches the reducer. No frame loop runs under reduced motion.

export type StageSnapshot = {
  // The clock between the last released event and the next, if one is running.
  readonly clock: StageClock | null;
  // The clock's display time at the last frame. It never moves back within a run.
  readonly ms: number | null;
  // Whether the model's text is typed out. False under reduced motion and once a run is skipped.
  readonly typing: boolean;
  // How many runs the page's player has begun. It stays 0 under the test state route, where the
  // wires hold their tickets still.
  readonly runs: number;
  // The current run's pacing, which the timeline draws with.
  readonly pacing: Pacing;
};

export type Stage = {
  // A paced run begins. Text is typed only when `animate` is set.
  readonly begin: (animate: boolean, pacing?: Pacing) => void;
  // Runs the clock toward the next event over the pacer's wait.
  readonly schedule: (release: Release) => void;
  // Runs a clock from the live adapter instead of the pacer.
  readonly run: (clock: StageClock | null) => void;
  // Ends this run's motion: no more clock, and all of the text at once.
  readonly skip: () => void;
  // Stops the clock and leaves the text as it is.
  readonly clear: () => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly snapshot: () => StageSnapshot;
};

const QUIET: StageSnapshot = {
  clock: null,
  ms: null,
  typing: false,
  runs: 0,
  pacing: DEFAULT_PACING,
};

function now(): number {
  return performance.now();
}

// The page's time and frames. A test passes its own.
export type StageTime = {
  readonly now: () => number;
  readonly requestFrame: (callback: (time: number) => void) => number;
  readonly cancelFrame: (handle: number) => void;
};

const PAGE_TIME: StageTime = {
  now,
  requestFrame: (callback) => requestAnimationFrame(callback),
  cancelFrame: (handle) => cancelAnimationFrame(handle),
};

export function createStage(time: StageTime = PAGE_TIME): Stage {
  let state: StageSnapshot = QUIET;
  let animate = false;
  let frame = 0;
  // The highest time shown in this run. Kept while no clock runs, so the next clock never shows
  // less.
  let shown: number | null = null;
  const listeners = new Set<() => void>();

  const set = (next: StageSnapshot): void => {
    if (
      next.clock === state.clock &&
      next.ms === state.ms &&
      next.typing === state.typing &&
      next.runs === state.runs &&
      next.pacing === state.pacing
    ) {
      return;
    }
    state = next;
    for (const listener of listeners) listener();
  };
  const stop = (): void => {
    if (frame !== 0) time.cancelFrame(frame);
    frame = 0;
  };
  const read = (clock: StageClock, at: number): number => {
    shown = readingAt(clock, at, shown);
    return shown;
  };
  const tick = (at: number): void => {
    const clock = state.clock;
    frame = 0;
    if (clock === null) return;
    set({ ...state, ms: read(clock, at) });
    if (!settledAt(clock, at)) frame = time.requestFrame(tick);
  };
  const start = (clock: StageClock | null): void => {
    stop();
    if (clock === null || !animate) {
      set({ ...state, clock: null, ms: null });
      return;
    }
    // Read the clock at the current time, not at its start: the live path may start the same clock
    // again, and showing its start for a frame would move the time back.
    set({ ...state, clock, ms: read(clock, time.now()) });
    frame = time.requestFrame(tick);
  };

  return {
    begin: (motion, pacing = DEFAULT_PACING) => {
      animate = motion;
      stop();
      shown = null;
      set({ clock: null, ms: null, typing: motion, runs: state.runs + 1, pacing });
    },
    schedule: (release) => {
      start(towardClock(release, time.now()));
    },
    run: start,
    skip: () => {
      animate = false;
      stop();
      set({ ...state, clock: null, ms: null, typing: false });
    },
    clear: () => {
      stop();
      shown = null;
      set({ ...state, clock: null, ms: null });
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => state,
  };
}

const StageContext = createContext<Stage | null>(null);

// One stage per page, so nothing is shared across navigations.
export function StageProvider(props: { readonly children: ReactNode }): ReactNode {
  const [stage] = useState(createStage);
  return createElement(StageContext.Provider, { value: stage }, props.children);
}

export function useStage(): Stage {
  const stage = useContext(StageContext);
  if (stage === null) throw new Error("the stage's hooks must be used within StageProvider");
  return stage;
}

function quiet(): StageSnapshot {
  return QUIET;
}

// This changes on every frame of a running clock, so only the timeline should read it whole. The
// server's snapshot is quiet, so hydration matches the prerendered page.
export function useStageSnapshot(): StageSnapshot {
  const stage = useStage();
  return useSyncExternalStore(stage.subscribe, stage.snapshot, quiet);
}

function notTyping(): boolean {
  return false;
}

// The typing switch alone, so its readers do not re-render on the clock's frames.
export function useStageTyping(): boolean {
  const stage = useStage();
  return useSyncExternalStore(stage.subscribe, () => stage.snapshot().typing, notTyping);
}

type Typer = {
  readonly set: (text: string, animate: boolean) => void;
  readonly stop: () => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly shown: () => string;
};

// Reveals a line one character every `msPerChar`, and continues when the text grows.
function createTyper(msPerChar: number): Typer {
  let typing: Typing = { text: "", shown: 0 };
  let frame = 0;
  // Where the running reveal started: how much was shown, and when.
  let from = 0;
  let startedAt = 0;
  const listeners = new Set<() => void>();

  const emit = (next: Typing): void => {
    const changed = next.text !== typing.text || next.shown !== typing.shown;
    typing = next;
    if (changed) for (const listener of listeners) listener();
  };
  const stop = (): void => {
    if (frame !== 0) cancelAnimationFrame(frame);
    frame = 0;
  };
  const step = (time: number): void => {
    emit(advance(typing, from, time - startedAt, msPerChar));
    frame = typing.shown < typing.text.length ? requestAnimationFrame(step) : 0;
  };

  return {
    set: (text, animate) => {
      if (!animate) {
        stop();
        emit({ text, shown: text.length });
        return;
      }
      const next = retarget(typing, text);
      // A cut (the text no longer extends what was shown) restarts the reveal from what is kept.
      if (next.shown !== typing.shown || frame === 0) {
        stop();
        from = next.shown;
        startedAt = now();
      }
      emit(next);
      if (next.shown < text.length && frame === 0) frame = requestAnimationFrame(step);
    },
    stop,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    shown: () => shownText(typing),
  };
}

// The part of `text` shown so far, or all of it unless `animate`. `TypedText` gives assistive
// technology the whole text.
export function useTyped(text: string, animate: boolean): string {
  const [typer] = useState(() => createTyper(tokens.duration["type-char"]));
  useEffect(() => {
    typer.set(text, animate);
  }, [typer, text, animate]);
  useEffect(() => () => typer.stop(), [typer]);
  const shown = useSyncExternalStore(typer.subscribe, typer.shown, () => text);
  if (!animate) return text;
  // Before the effect has seen a new text, keep only the part the two texts share.
  return shownText(retarget({ text: shown, shown: shown.length }, text));
}
