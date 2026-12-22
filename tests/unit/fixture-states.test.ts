import { describe, expect, it } from "vitest";
import { stateRequest, STATE_NAMES } from "@/lib/replay/fixture-states";
import { startStateRun } from "@/lib/replay/state-run";
import type { TraceSource } from "@/lib/replay/load";
import { reduce } from "@/lib/run/reducer";
import { initialState, type RunState } from "@/lib/run/state";
import { STATE_PRESETS } from "@/lib/replay/state-presets";
import type { AgentEvent } from "@/lib/schema";
import type { TraceMeta } from "@/components/shell/trace-meta";
import { FIXTURE_NAMES, fixture, indexOf, unstamped } from "./helpers/runs";

// Each state reaches its preset, and every bad request ends on the idle page with the loader's
// run-error, never on another state. The module never reads the flag: a normal build hands it null
// presets.

type StateUi = Parameters<Parameters<typeof startStateRun>[0]["setUi"]>[0];

// The fixture route, served from the files the way the route serves them.
const source: TraceSource = (name) => {
  const known = FIXTURE_NAMES.find((candidate) => candidate === name);
  if (known === undefined) return Promise.reject(new Error("the fixture route answered 404"));
  return Promise.resolve(fixture(known));
};

type Run = {
  readonly outcome: Awaited<ReturnType<typeof startStateRun>>;
  readonly events: AgentEvent[];
  readonly ui: StateUi[];
  readonly meta: TraceMeta[];
  readonly state: RunState;
};

async function open(search: string): Promise<Run> {
  const events: AgentEvent[] = [];
  const ui: StateUi[] = [];
  const meta: TraceMeta[] = [];
  const outcome = await startStateRun({
    search,
    presets: STATE_PRESETS,
    apply: (event) => events.push(event),
    setUi: (fields) => ui.push(fields),
    setMeta: (next) => meta.push(next),
    source,
  });
  return { outcome, events, ui, meta, state: events.reduce(reduce, initialState()) };
}

const IDLE_UI = { drawerOpen: false, tab: "answer", traceView: "events" };

describe("the state route", () => {
  it.each(STATE_NAMES.map((name) => [name]))("?state=%s reaches its preset", async (name) => {
    const preset = STATE_PRESETS[name];
    const run = await open(`?state=${name}`);
    // Before the run, and again once it has stopped, so the drawer's own reactions to the run's
    // transitions never outlast the preset.
    expect(run.ui).toEqual(preset.fixture === null ? [preset.ui] : [preset.ui, preset.ui]);
    if (preset.fixture === null) {
      expect(run.outcome).toEqual({ kind: "ready", state: name, played: null });
      expect(run.events).toEqual([]);
      expect(run.meta).toEqual([]);
      return;
    }
    const trace = fixture(preset.fixture === "mcp-run" ? "mcp-run" : "fit-run");
    const count = preset.pause === "last" ? trace.events.length : (preset.pause ?? -1) + 1;
    expect(unstamped(run.events)).toEqual(trace.events.slice(0, count));
    expect(run.meta).toEqual([{ kind: "fixture", name: preset.fixture }]);
    expect(run.outcome).toMatchObject({ kind: "ready", state: name });
  });

  it("running holds the run with the third call of step 1 open and nothing after it", async () => {
    const run = await open("?state=running");
    expect(run.state.status).toBe("running");
    expect(run.state.callOrder).toEqual(["c1", "c2", "c3"]);
    expect(Object.values(run.state.calls).map((call) => call.status)).toEqual([
      "open",
      "open",
      "open",
    ]);
  });

  it("pause overrides the preset's index, and last plays to the end", async () => {
    const fit = fixture("fit-run").events;
    const early = await open("?state=answer&pause=3");
    expect(unstamped(early.events)).toEqual(fit.slice(0, 4));
    expect(early.outcome).toEqual({ kind: "ready", state: "answer", played: "paused" });
    const last = await open("?state=running&pause=last");
    expect(unstamped(last.events)).toEqual(fit);
    expect(last.outcome).toEqual({ kind: "ready", state: "running", played: "finished" });
  });

  it("fixture replaces the state's fixture: a refused, a failed and an errored run reach the page", async () => {
    const run = await open("?state=answer&fixture=gate-injection-run");
    expect(unstamped(run.events)).toEqual(fixture("gate-injection-run").events);
    expect(run.meta).toEqual([{ kind: "fixture", name: "gate-injection-run" }]);
    expect(run.state.gate?.verdict).toBe("refuse");
    const eval_ = await open(`?state=answer&fixture=eval-grounding-run&pause=last`);
    expect(eval_.state.eval?.verdict).toBe("failed");
    const at = indexOf(fixture("tool-error-run").events, "tool-error");
    const errored = await open(`?state=running&fixture=tool-error-run&pause=${at}`);
    expect(errored.state.calls.c1?.status).toBe("error");
  });
});

describe("a bad request renders idle with the loader's run-error, never another state", () => {
  it.each([
    ["?state=nope", "state 'nope' is not one of"],
    ["?state=answer&fixture=no-such-run", "trace 'no-such-run' could not be loaded"],
    ["?state=answer&pause=25", "pause 25 is out of range: the trace has 25 events"],
    ["?state=answer&pause=-1", "pause '-1' is neither a number nor 'last'"],
    ["?state=answer&pause=soon", "pause 'soon' is neither a number nor 'last'"],
    ["?state=idle&pause=3", "state 'idle' plays no fixture"],
  ])("%s", async (search, message) => {
    const run = await open(search);
    expect(run.outcome).toMatchObject({ kind: "error" });
    expect(run.ui).toEqual([IDLE_UI]);
    expect(run.meta).toEqual([]);
    expect(run.events).toHaveLength(1);
    expect(run.events[0]?.type).toBe("run-error");
    expect(run.state.status).toBe("error");
    expect(run.state.errorMessage).toContain(message);
  });
});

describe("when the route is off", () => {
  it("without the flag the server hands over no presets, and nothing is read, set or played", async () => {
    expect(stateRequest("?state=answer", false)).toBeNull();
    const outcome = await startStateRun({
      search: "?state=answer",
      presets: null,
      apply: () => {
        throw new Error("nothing may be applied");
      },
      setUi: () => {},
      setMeta: () => {},
      source,
    });
    expect(outcome).toEqual({ kind: "none" });
  });

  it("a page opened without ?state is not under the route", () => {
    expect(stateRequest("", true)).toBeNull();
    expect(stateRequest("?pause=3", true)).toBeNull();
    expect(stateRequest("?state=trace&pause=last&fixture=fit-run", true)).toEqual({
      state: "trace",
      pause: "last",
      fixture: "fit-run",
    });
  });
});
