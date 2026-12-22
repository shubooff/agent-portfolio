"use client";

import {
  createContext,
  createElement,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";
import { createPlayer, ownRunId, type Player } from "@/lib/replay/player";
import { runErrorEvent } from "@/lib/replay/run-error";
import { costTable, createPacer, type Pacer, viewportPacing } from "@/lib/replay/pacer";
import type { LivePlay } from "@/lib/agent/live-source";
import { useStage } from "@/lib/replay/stage-store";
import type { LoadResult } from "@/lib/replay/load";
import { type QueryFixtures, querySource } from "@/lib/replay/query-source";
import { useApply } from "@/lib/run/store";
import { type ContactCarry, useSetUi, useUiSnapshot } from "@/lib/ui/store";
import { type TraceMeta, traceMetaOf, useSetTraceMeta } from "@/components/shell/trace-meta";
import type { Trace } from "@/lib/schema";

// The page's one run player. It paces a recorded trace or a live run into the run store and draws
// nothing. Every new start stops the run before it.
//
// Every start also settles the text `Start again` carries over: the replay it was made for keeps
// it, any other start drops it.
const loader = () => import("@/lib/replay/load");
const liveSource = () => import("@/lib/agent/live-source");

type Play = (trace: Trace, meta: TraceMeta) => ReturnType<Player["play"]>;
type PlayQuery = (queryId: string, options?: { readonly carry?: ContactCarry }) => void;
// Replays the contact query, whatever run raised the draft. A live run has no query id to replay.
type PlayContact = (options?: { readonly carry?: ContactCarry }) => void;

// Posts a prompt to `/api/agent` and plays its events. The board keeps playing until the server
// accepts the run, so a refusal leaves it as it was.
//
// Only one live question runs at a time. A second is refused as `busy` instead of replacing the
// first, because every accepted request reserves daily budget and counts against the visitor's rate
// limit. `onAccept` is called before the first event is applied.
type PlayLive = (prompt: string, options?: { readonly onAccept?: () => void }) => Promise<LivePlay>;

type RunPlayerValue = {
  // Plays a trace already in hand and resolves with how it ended. No hook exposes it: the page plays
  // by query id, and the unit tests use this one.
  readonly play: Play;
  readonly playQuery: PlayQuery;
  readonly playContact: PlayContact;
  readonly playLive: PlayLive;
  // Stops the live question in flight, whether it is still a request or already a run.
  readonly stopLive: () => void;
  // Shows the rest of the run at once: no more waits, motion or typing. A live run still waits for
  // events the server has not sent.
  readonly skip: () => void;
};

const RunPlayerContext = createContext<RunPlayerValue | null>(null);

export function RunPlayer(props: {
  readonly children: ReactNode;
  // Fixtures that replace recordings, in a test build only. Null otherwise.
  readonly queryFixtures: QueryFixtures | null;
  // The scripted contact run, built on the server when the page prerenders.
  readonly contactRun: Trace;
}): ReactNode {
  const apply = useApply();
  const setMeta = useSetTraceMeta();
  const setUi = useSetUi();
  const getUi = useUiSnapshot();
  // The stage clock and the typing follow this player's runs only. The state route's own player is
  // instant and tells the stage nothing.
  const stage = useStage();
  // The pacing is chosen when each run starts, from the viewport width and the motion setting.
  const [player] = useState(() => createPlayer({ apply, onSchedule: stage.schedule }));
  // A trace loads before it plays, so a load that finishes after a newer start must play nothing.
  // Each start takes a ticket to tell.
  const [tickets] = useState(createTickets);
  // A run in flight stops when the page unmounts the player, instead of writing to a store nothing
  // shows.
  const [live] = useState(createLiveSlot);
  const stopLive = (): void => live.stop();
  useEffect(
    () => () => {
      player.cancel();
      live.stop();
    },
    [player, live],
  );

  useEffect(() => {
    const controller = new AbortController();
    const preload = (): void => {
      controller.abort();
      // A failed preload is not an error: the run that needs the module asks again and reports it.
      void Promise.allSettled([loader(), liveSource()]);
    };
    for (const type of ["pointerover", "focusin"] as const) {
      document.addEventListener(type, preload, { signal: controller.signal, passive: true });
    }
    return () => {
      controller.abort();
    };
  }, []);

  const begin = (trace: Trace): ReturnType<Player["play"]> => {
    const pacing = viewportPacing();
    stage.begin(!pacing.reducedMotion, pacing);
    return player.play(trace, pacing);
  };

  // Written only when it changes, so a start with nothing to drop causes no update.
  const carry = (value: ContactCarry | null): void => {
    if (getUi().contactCarry !== value) setUi({ contactCarry: value });
  };

  const play: Play = (trace, meta) => {
    stopLive();
    tickets.take();
    carry(null);
    setMeta(meta);
    return begin(trace);
  };

  const playQuery: PlayQuery = (queryId, options) => {
    stopLive();
    const ticket = tickets.take();
    carry(options?.carry ?? null);
    if (queryId === props.contactRun.queryId) {
      setMeta({ kind: "scripted" });
      void begin(props.contactRun);
      return;
    }
    const load = async (): Promise<LoadResult> => {
      try {
        const { loadTrace } = await loader();
        return await loadTrace(queryId, querySource(props.queryFixtures));
      } catch {
        return { ok: false, message: `trace '${queryId}' could not be loaded: the network failed` };
      }
    };
    void load().then((loaded) => {
      if (!tickets.isLatest(ticket)) return;
      if (!loaded.ok) {
        // The replay this carry was made for never reaches a draft.
        carry(null);
        // Nothing plays in the query's place. The error is shown as a run of its own, with a fresh
        // runId, so the reducer accepts it even after a finished run.
        player.cancel();
        stage.clear();
        apply(runErrorEvent(loaded.message, ownRunId(queryId)));
        return;
      }
      setMeta(traceMetaOf(loaded.trace));
      void begin(loaded.trace);
    });
  };

  const playContact: PlayContact = (options) => {
    const queryId = props.contactRun.queryId;
    // The scripted run always names its query. If it did not, playing nothing is better than
    // playing the wrong run.
    if (queryId !== null) playQuery(queryId, options);
  };

  const playLive: PlayLive = async (prompt, options) => {
    if (live.busy()) return { kind: "busy" };
    const controller = live.request();
    const source = await liveSource().catch(() => null);
    if (source === null) {
      live.finish(controller);
      return { kind: "refused", refusal: null, status: null, retryAfterSec: null };
    }
    const started = await source.startLiveRun(prompt, controller.signal);
    if (!started.ok) {
      live.finish(controller);
      if (started.cancelled) return { kind: "cancelled" };
      const { refusal, status, retryAfterSec } = started;
      return { kind: "refused", refusal, status, retryAfterSec };
    }
    if (controller.signal.aborted) {
      live.finish(controller);
      await started.body.cancel().catch(() => {});
      return { kind: "cancelled" };
    }
    // Accepted: from here this run owns the board.
    live.accept(controller);
    tickets.take();
    carry(null);
    player.cancel();
    // A live run has no recording details for the badge.
    setMeta(null);
    options?.onAccept?.();
    const pacing = viewportPacing();
    stage.begin(!pacing.reducedMotion, pacing);
    const pacer = createPacer({ costs: costTable(pacing) });
    const skipped = live.pace(pacer);
    const played = await source.playLive(started.body, {
      apply,
      pacer,
      onClock: stage.run,
      animate: !pacing.reducedMotion,
      signal: controller.signal,
      skipped,
    });
    live.finish(controller);
    // Another start or the unmount stopped it. That is a cancel, so nothing is said about it under
    // the run that replaced it.
    if (played.outcome === "cancelled") return { kind: "cancelled" };
    return { kind: "played", outcome: played.outcome, dropped: played.dropped };
  };

  const skip = (): void => {
    stage.skip();
    player.skip();
    live.skip();
  };

  return createElement(
    RunPlayerContext.Provider,
    { value: { play, playQuery, playContact, playLive, stopLive, skip } },
    props.children,
  );
}

// The abort controllers of the live path: one for the request waiting for an answer, one for the
// run that is playing. They are separate because a refused request must not stop the run on the
// board. They sit behind methods so the component never writes to a value `useState` returned.
function createLiveSlot(): {
  busy: () => boolean;
  request: () => AbortController;
  accept: (controller: AbortController) => void;
  pace: (pacer: Pacer) => AbortSignal;
  skip: () => void;
  stop: () => void;
  finish: (controller: AbortController) => void;
} {
  let waiting: AbortController | null = null;
  let current: AbortController | null = null;
  let pacer: Pacer | null = null;
  let skipped = new AbortController();
  return {
    busy: () => waiting !== null || current !== null,
    request: () => {
      waiting?.abort();
      waiting = new AbortController();
      return waiting;
    },
    accept: (controller) => {
      if (waiting === controller) waiting = null;
      if (current !== controller) current?.abort();
      current = controller;
    },
    pace: (next) => {
      pacer = next;
      skipped = new AbortController();
      return skipped.signal;
    },
    skip: () => {
      pacer?.skip();
      skipped.abort();
    },
    stop: () => {
      waiting?.abort();
      waiting = null;
      current?.abort();
      current = null;
    },
    finish: (controller) => {
      if (waiting === controller) waiting = null;
      if (current !== controller) return;
      current = null;
      pacer = null;
    },
  };
}

function createTickets(): { take: () => number; isLatest: (ticket: number) => boolean } {
  let latest = 0;
  return {
    take: () => {
      latest += 1;
      return latest;
    },
    isLatest: (ticket) => ticket === latest,
  };
}

function useRunPlayer(): RunPlayerValue {
  const value = useContext(RunPlayerContext);
  if (value === null) throw new Error("the run player's hooks must be used within RunPlayer");
  return value;
}

// Plays a featured query's recorded run by its id.
export function usePlayQuery(): PlayQuery {
  return useRunPlayer().playQuery;
}

export function usePlayContact(): PlayContact {
  return useRunPlayer().playContact;
}

// Posts a question to the live endpoint and plays its run.
export function usePlayLive(): PlayLive {
  return useRunPlayer().playLive;
}

export function useStopLive(): () => void {
  return useRunPlayer().stopLive;
}

// Shows the rest of the current run at once.
export function useSkipRun(): () => void {
  return useRunPlayer().skip;
}
