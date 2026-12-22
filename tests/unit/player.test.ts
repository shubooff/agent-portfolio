import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadTrace, resolvePause, type TraceSource } from "@/lib/replay/load";
import { runErrorEvent } from "@/lib/replay/run-error";
import { createInstantPacer, createPacer, GAP_CAP_MS, ZERO_COSTS } from "@/lib/replay/pacer";
import { createPlayer } from "@/lib/replay/player";
import { reduce, reduceAll } from "@/lib/run/reducer";
import { initialState, type RunState } from "@/lib/run/state";
import { AgentEventSchema, RunErrorEventSchema, type AgentEvent, type Trace } from "@/lib/schema";
import { fixture, unstamped } from "./helpers/runs";

// One long recorded gap: run-start at 0, a refused gate at 4000 ms, run-finish just after. The
// costs are zero, so every wait is the capped gap alone.
function slowTrace(): Trace {
  const trace = fixture("gate-on-topic-run");
  return {
    ...trace,
    events: trace.events.map((event, index) =>
      AgentEventSchema.parse({ ...event, atMs: index === 0 ? 0 : 4000 + index }),
    ),
  };
}

function recorder(): { readonly events: AgentEvent[]; readonly apply: (e: AgentEvent) => void } {
  const events: AgentEvent[] = [];
  return { events, apply: (event) => events.push(event) };
}

const noCosts = (): ReturnType<typeof createPacer> => createPacer({ costs: ZERO_COSTS });

describe("the player", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("a 4 s recorded gap advances after the cap, not after 4 s", async () => {
    const { events, apply } = recorder();
    const done = createPlayer({ apply, pacer: noCosts() }).play(slowTrace());
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(GAP_CAP_MS - 1);
    expect(events).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(events).toHaveLength(2);
    await vi.runAllTimersAsync();
    await expect(done).resolves.toBe("finished");
    expect(unstamped(events)).toEqual(slowTrace().events);
  });

  it("every event keeps its recorded atMs", async () => {
    const { events, apply } = recorder();
    const trace = fixture("fit-run");
    const done = createPlayer({ apply }).play(trace);
    await vi.runAllTimersAsync();
    await expect(done).resolves.toBe("finished");
    expect(events.map((event) => event.atMs)).toEqual(trace.events.map((event) => event.atMs));
  });

  it("abort emits nothing further and resolves cancelled", async () => {
    const { events, apply } = recorder();
    const controller = new AbortController();
    const done = createPlayer({ apply, signal: controller.signal, pacer: noCosts() }).play(
      slowTrace(),
    );
    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    await expect(done).resolves.toBe("cancelled");
    await vi.runAllTimersAsync();
    expect(events).toHaveLength(1);
  });

  it("cancel() emits nothing further, resolves cancelled and adds no run-error", async () => {
    const { events, apply } = recorder();
    const player = createPlayer({ apply, pacer: noCosts() });
    const done = player.play(slowTrace());
    await vi.advanceTimersByTimeAsync(10);
    player.cancel();
    await vi.runAllTimersAsync();
    await expect(done).resolves.toBe("cancelled");
    expect(events.map((event) => event.type)).toEqual(["run-start"]);
  });

  it("skip() plays the rest at once, whole and in order, and the next run waits again", async () => {
    const { events, apply } = recorder();
    const trace = fixture("fit-run");
    const player = createPlayer({ apply });
    const done = player.play(trace);
    await vi.advanceTimersByTimeAsync(700);
    expect(events.length).toBeLessThan(trace.events.length);
    player.skip();
    await vi.advanceTimersByTimeAsync(0);
    await expect(done).resolves.toBe("finished");
    expect(unstamped(events)).toEqual(trace.events);

    events.length = 0;
    void player.play(trace);
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toHaveLength(1);
    player.cancel();
  });

  it("skip() with nothing playing does nothing", async () => {
    const { events, apply } = recorder();
    const player = createPlayer({ apply, pacer: noCosts() });
    player.skip();
    void player.play(slowTrace());
    await vi.advanceTimersByTimeAsync(10);
    expect(events).toHaveLength(1);
    player.cancel();
  });

  it("a second play cancels the first and starts again at index 0", async () => {
    const { events, apply } = recorder();
    const player = createPlayer({ apply, pacer: noCosts() });
    const first = player.play(slowTrace());
    await vi.advanceTimersByTimeAsync(10);
    const second = player.play(fixture("fit-run"));
    await vi.runAllTimersAsync();
    await expect(first).resolves.toBe("cancelled");
    await expect(second).resolves.toBe("finished");
    const fit = fixture("fit-run").events;
    expect(unstamped(events)).toEqual([slowTrace().events[0], ...fit]);
    const state = events.reduce(reduce, initialState());
    expect(state.runId).toBe(events[1]?.type === "run-start" ? events[1].runId : null);
    expect(state).toMatchObject({ status: "finished", dropped: 0 });
  });

  it("pauseAt 0 stops after the first event; an index after that one; last plays all", async () => {
    const trace = fixture("fit-run");
    for (const [pauseAt, count, outcome] of [
      [0, 1, "paused"],
      [7, 8, "paused"],
      ["last", trace.events.length, "finished"],
      [trace.events.length - 1, trace.events.length, "finished"],
      [-1, 0, "paused"],
    ] as const) {
      const { events, apply } = recorder();
      const done = createPlayer({ apply, pauseAt, pacer: createInstantPacer() }).play(trace);
      await vi.runAllTimersAsync();
      await expect(done, String(pauseAt)).resolves.toBe(outcome);
      expect(unstamped(events), String(pauseAt)).toEqual(trace.events.slice(0, count));
    }
  });

  it("stamps a fresh runId on each play's run-start and changes nothing else", async () => {
    const { events, apply } = recorder();
    const player = createPlayer({ apply, pacer: createInstantPacer() });
    const trace = fixture("fit-run");
    await player.play(trace);
    await player.play(trace);
    const starts = events.filter((event) => event.type === "run-start");
    expect(starts).toHaveLength(2);
    expect(new Set(starts.map((event) => event.runId)).size).toBe(2);
    expect(unstamped(events)).toEqual([...trace.events, ...trace.events]);
    // A second player on the same page cannot repeat a runId the first one used.
    const other = recorder();
    await createPlayer({ apply: other.apply, pacer: createInstantPacer() }).play(trace);
    const third = other.events[0];
    expect(third?.type === "run-start" && starts.every((s) => s.runId !== third.runId)).toBe(true);
  });

  it("a runId at the schema's limit stays within it once stamped", async () => {
    const { events, apply } = recorder();
    const trace = fixture("fit-run");
    const long = {
      ...trace,
      events: trace.events.map((event) =>
        event.type === "run-start" ? { ...event, runId: "r".repeat(64) } : event,
      ),
    };
    await createPlayer({ apply, pacer: createInstantPacer() }).play(long);
    expect(AgentEventSchema.safeParse(events[0]).success).toBe(true);
  });

  it("an instant pacer plays a whole run without waiting on any timer", async () => {
    const { events, apply } = recorder();
    const trace = fixture("fit-run");
    const done = createPlayer({ apply, pacer: createInstantPacer() }).play(trace);
    await expect(done).resolves.toBe("finished");
    expect(events).toHaveLength(trace.events.length);
  });
});

// A restart has its own runId, which the reducer treats as a fresh run. This uses the real reducer.
describe("each play is a fresh run on the board", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // The run store keeps every event but the answer channel's.
  const kept = (events: readonly AgentEvent[]): AgentEvent[] =>
    events.filter((event) => event.type !== "text-delta" && event.type !== "block");

  function board(): { readonly states: RunState[]; readonly apply: (e: AgentEvent) => void } {
    const states: RunState[] = [initialState()];
    return {
      states,
      apply: (event) => {
        const last = states.at(-1) ?? initialState();
        states.push(reduce(last, event));
      },
    };
  }

  it("playing the same trace twice runs it twice", async () => {
    const { states, apply } = board();
    const player = createPlayer({ apply, pacer: createInstantPacer() });
    const trace = fixture("fit-run");
    await player.play(trace);
    const afterFirst = states.length;
    expect(states.at(-1)).toMatchObject({ status: "finished", dropped: 0 });
    await player.play(trace);
    const second = states.slice(afterFirst);
    expect(second[0]).toMatchObject({ status: "running", dropped: 0 });
    expect(second[0]?.events).toHaveLength(1);
    expect(second.at(-1)).toMatchObject({ status: "finished", dropped: 0 });
    expect(unstamped(second.at(-1)?.events ?? [])).toEqual(kept(trace.events));
    expect(second.at(-1)?.runId).not.toBe(states[afterFirst - 1]?.runId);
  });

  it("restarting mid-run starts again at index 0 on a reset board", async () => {
    const { states, apply } = board();
    const player = createPlayer({ apply, pacer: noCosts() });
    const trace = fixture("fit-run");
    const first = player.play(trace);
    // Part-way: some events applied, the run not finished.
    await vi.advanceTimersByTimeAsync(3000);
    const before = states.at(-1);
    expect(before?.status).toBe("running");
    expect(before?.events.length).toBeGreaterThan(3);
    expect(before?.events.length).toBeLessThan(trace.events.length);
    const restarted = states.length;
    const second = player.play(trace);
    await vi.runAllTimersAsync();
    await expect(first).resolves.toBe("cancelled");
    await expect(second).resolves.toBe("finished");
    expect(states[restarted]).toMatchObject({ status: "running", dropped: 0 });
    expect(states[restarted]?.events).toHaveLength(1);
    expect(states.at(-1)).toMatchObject({ status: "finished", dropped: 0 });
    expect(unstamped(states.at(-1)?.events ?? [])).toEqual(kept(trace.events));
  });
});

describe("the loader", () => {
  const good: TraceSource = () => Promise.resolve(fixture("mcp-run"));

  it("answers ok with the parsed trace", async () => {
    await expect(loadTrace("mcp-run", good)).resolves.toEqual({
      ok: true,
      trace: fixture("mcp-run"),
    });
  });

  it("a source that throws is a failure value, not a throw", async () => {
    const result = await loadTrace("x", () => Promise.reject(new Error("disk on fire")));
    expect(result).toEqual({ ok: false, message: "trace 'x' could not be loaded: disk on fire" });
  });

  it("a truncated trace is a failure naming the problem", async () => {
    const truncated = { ...fixture("fit-run"), events: fixture("fit-run").events.slice(0, 2) };
    const result = await loadTrace("fit-run", () => Promise.resolve(truncated));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toMatch(/^trace 'fit-run' is not a valid trace: /);
  });

  it("a non-2xx fetch is a failure", async () => {
    const source: TraceSource = async (name) => {
      const response = new Response(null, { status: 404 });
      if (!response.ok)
        throw new Error(`the fixture route answered ${response.status} for ${name}`);
      return response.json();
    };
    await expect(loadTrace("nope", source)).resolves.toEqual({
      ok: false,
      message: "trace 'nope' could not be loaded: the fixture route answered 404 for nope",
    });
  });

  it("a failure becomes the run-error the reducer accepts while idle", () => {
    const event = runErrorEvent("trace 'x' could not be loaded");
    expect(RunErrorEventSchema.safeParse(event).success).toBe(true);
    const state = reduce(initialState(), event);
    expect(state).toMatchObject({ status: "error", errorMessage: "trace 'x' could not be loaded" });
  });

  it("given a runId, a failure is a run of its own, which replaces a finished run", () => {
    const done = reduceAll(initialState(), fixture("fit-run").events);
    expect(done.status).toBe("finished");
    const event = runErrorEvent("trace 'x' could not be loaded", "x#4");
    expect(event.runId).toBe("x#4");
    expect(reduce(done, event)).toMatchObject({
      runId: "x#4",
      status: "error",
      prompt: null,
      errorMessage: "trace 'x' could not be loaded",
    });
    expect(runErrorEvent("trace 'x' could not be loaded")).not.toHaveProperty("runId");
  });

  it("a message longer than the event can carry is clipped, never refused", () => {
    const max = RunErrorEventSchema.shape.message.maxLength ?? 0;
    const event = runErrorEvent("x".repeat(max * 3));
    expect(event.message).toHaveLength(max);
    expect(event.message.endsWith("…")).toBe(true);
    expect(runErrorEvent("   ").message).toBe("the run could not start");
  });
});

describe("pause values", () => {
  const trace = fixture("fit-run");
  const length = trace.events.length;

  it("an index of the trace or last", () => {
    expect(resolvePause("0", trace)).toEqual({ ok: true, pauseAt: 0 });
    expect(resolvePause("7", trace)).toEqual({ ok: true, pauseAt: 7 });
    expect(resolvePause(String(length - 1), trace)).toEqual({ ok: true, pauseAt: length - 1 });
    expect(resolvePause("last", trace)).toEqual({ ok: true, pauseAt: "last" });
  });

  it("absent, the caller's default", () => {
    expect(resolvePause(null, trace)).toEqual({ ok: true, pauseAt: "last" });
    expect(resolvePause(null, trace, 7)).toEqual({ ok: true, pauseAt: 7 });
  });

  it.each(["", "-1", "1.5", "1e2", "seven", "LAST", " 3", "0x1"])(
    "%j is neither a number nor last: a failure",
    (raw) => {
      const result = resolvePause(raw, trace);
      expect(result).toEqual({
        ok: false,
        message: `pause '${raw}' is neither a number nor 'last'`,
      });
    },
  );

  it("an index past the end is out of range: a failure", () => {
    expect(resolvePause(String(length), trace)).toEqual({
      ok: false,
      message: `pause ${length} is out of range: the trace has ${length} events`,
    });
  });
});
