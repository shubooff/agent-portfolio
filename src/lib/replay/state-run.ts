import type { AgentEvent } from "@/lib/schema";
import type { TraceMeta } from "@/components/shell/trace-meta";
import {
  fixtureSource,
  IDLE_UI,
  isStateName,
  STATE_NAMES,
  type StateName,
  type StatePresets,
  stateRequest,
  type StateUi,
} from "./fixture-states";
import { loadTrace, resolvePause, type TraceSource } from "./load";
import { createInstantPacer } from "./pacer";
import { createPlayer, type PlayOutcome } from "./player";
import { runErrorEvent } from "./run-error";

// Plays a test state's fixture. Loaded on demand, only in a build made with the test flag.

export type StateRunOutcome =
  | { readonly kind: "none" }
  | { readonly kind: "ready"; readonly state: StateName; readonly played: PlayOutcome | null }
  | { readonly kind: "error"; readonly message: string };

export type StateRunOptions = {
  readonly search: string;
  // Null in a build without the flag, where the page passes nothing.
  readonly presets: StatePresets | null;
  readonly apply: (event: AgentEvent) => void;
  readonly setUi: (fields: StateUi) => void;
  readonly setMeta: (meta: TraceMeta) => void;
  readonly signal?: AbortSignal;
  // The fixture route, unless a test hands over its own.
  readonly source?: TraceSource;
};

// Bring the page to the requested state. Every failure ends the same way: the idle page, with the
// loader's `run-error` in the drawer's status line. It never falls back to another state.
export async function startStateRun(options: StateRunOptions): Promise<StateRunOutcome> {
  if (options.presets === null) return { kind: "none" };
  const request = stateRequest(options.search, true);
  if (request === null) return { kind: "none" };

  const fail = (message: string): StateRunOutcome => {
    if (options.signal?.aborted === true) return { kind: "error", message };
    options.setUi(IDLE_UI);
    options.apply(runErrorEvent(message));
    return { kind: "error", message };
  };

  if (!isStateName(request.state)) {
    return fail(`state '${request.state}' is not one of ${STATE_NAMES.join(", ")}`);
  }
  const state = request.state;
  const preset = options.presets[state];
  const fixture = request.fixture ?? preset.fixture;

  if (fixture === null) {
    if (request.pause !== null) {
      return fail(
        `state '${state}' plays no fixture, so pause '${request.pause}' has no run to stop`,
      );
    }
    options.setUi(preset.ui);
    return { kind: "ready", state, played: null };
  }

  const loaded = await loadTrace(fixture, options.source ?? fixtureSource);
  if (options.signal?.aborted === true) return { kind: "ready", state, played: "cancelled" };
  if (!loaded.ok) return fail(loaded.message);

  const pause = resolvePause(request.pause, loaded.trace, preset.pause ?? "last");
  if (!pause.ok) return fail(pause.message);

  options.setUi(preset.ui);
  options.setMeta({ kind: "fixture", name: fixture });
  const player = createPlayer({
    apply: options.apply,
    pauseAt: pause.pauseAt,
    pacer: createInstantPacer(),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  const played = await player.play(loaded.trace);
  // The run's own start and end moved the drawer, so the preset's is set again. The signal is read
  // through a function because it may have been aborted since the check above, whose narrowing
  // TypeScript would otherwise keep.
  const aborted = (): boolean => options.signal?.aborted === true;
  if (!aborted()) options.setUi(preset.ui);
  return { kind: "ready", state, played };
}
