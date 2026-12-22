import { describe, expect, it } from "vitest";
import { displayTimes } from "@/lib/run/display";
import { bySeq, lanes, type Segment } from "@/lib/run/lanes";
import { reduceAll } from "@/lib/run/reducer";
import { initialState } from "@/lib/run/state";
import type { AgentEvent } from "@/lib/schema";
import {
  contactApproved,
  contactDenied,
  contactRun,
  FIXTURE_NAMES,
  fitRun,
  fixture,
  indexOf,
  mcpRun,
  refusedRun,
  toolErrorRun,
} from "./helpers/runs";

// Each case builds the timeline from the reduced run, not the raw events. Bars are on display time:
// `shown()` is an event's, from `displayTimes()` on the desktop table, and `atMs()` is its measured
// time.

// As the board builds it: the run's accepted events and the answer channel's, in seq order. Both
// take the pacer's time, so both place the bars on display time.
function timeline(events: readonly AgentEvent[]): ReturnType<typeof lanes> {
  const answer = events.filter((event) => event.type === "text-delta" || event.type === "block");
  return lanes(bySeq(reduceAll(initialState(), events).events, answer));
}

function atMs(events: readonly AgentEvent[], type: AgentEvent["type"], nth = 0): number {
  return events[indexOf(events, type, nth)]?.atMs ?? -1;
}

function shown(events: readonly AgentEvent[], type: AgentEvent["type"], nth = 0): number {
  return displayTimes(events)[indexOf(events, type, nth)] ?? -1;
}

function seqOf(events: readonly AgentEvent[], type: AgentEvent["type"], nth = 0): number {
  return events[indexOf(events, type, nth)]?.seq ?? -1;
}

function segments(events: readonly AgentEvent[], key: string): readonly Segment[] {
  return timeline(events).rows.find((row) => row.key === key)?.segments ?? [];
}

// The main run cut after its first call, ended by a run-error: what a live run that failed looks like.
function erroredRun(): AgentEvent[] {
  const head = fitRun().slice(0, indexOf(fitRun(), "tool-call") + 1);
  return [...head, { type: "run-error", seq: head.length, atMs: 2000, message: "stream ended" }];
}

const RUNS = {
  fit: fitRun(),
  "fit-live-after-step-1": fitRun().slice(0, indexOf(fitRun(), "step-finish") + 1),
  "fit-live-in-step-3": fitRun().slice(0, indexOf(fitRun(), "step-start", 2) + 1),
  refused: refusedRun(),
  "tool-error": toolErrorRun(),
  mcp: mcpRun(),
  contact: contactRun(),
  "contact-approved": contactApproved(),
  "contact-denied": contactDenied(),
};

// Every named fixture, two live prefixes of the main run, and the contact runs, which stay in code.
const SNAPSHOTS: Readonly<Record<string, readonly AgentEvent[]>> = {
  ...Object.fromEntries(FIXTURE_NAMES.map((name) => [name, fixture(name).events])),
  "fit-run-live-after-step-1": RUNS["fit-live-after-step-1"],
  "fit-run-live-in-step-3": RUNS["fit-live-in-step-3"],
  contact: RUNS.contact,
  "contact-approved": RUNS["contact-approved"],
  "contact-denied": RUNS["contact-denied"],
};

describe("lanes()", () => {
  it.each(Object.keys(SNAPSHOTS))("the lanes of %s match the committed snapshot", (name) => {
    expect(timeline(SNAPSHOTS[name] ?? [])).toMatchSnapshot();
  });

  it("gate and context segments: drawn on display time, measured by their events' atMs", () => {
    const run = RUNS.fit;
    expect(segments(run, "gate")).toEqual([
      {
        kind: "gate",
        startMs: 0,
        endMs: shown(run, "gate-result"),
        startAtMs: 0,
        endAtMs: atMs(run, "gate-result"),
        startSeq: seqOf(run, "run-start"),
        endSeq: seqOf(run, "gate-result"),
        label: "pass",
        callId: null,
        error: false,
      },
    ]);
    expect(segments(run, "context")).toEqual([
      {
        kind: "context",
        startMs: shown(run, "gate-result"),
        endMs: shown(run, "context-ready"),
        startAtMs: atMs(run, "gate-result"),
        endAtMs: atMs(run, "context-ready"),
        startSeq: seqOf(run, "gate-result"),
        endSeq: seqOf(run, "context-ready"),
        label: "context",
        callId: null,
        error: false,
      },
    ]);
  });

  it("each segment names the events that start and end it, by seq", () => {
    const run = RUNS.fit;
    const agent = segments(run, "agent");
    expect(agent.map((s) => [s.kind, s.startSeq, s.endSeq])).toEqual([
      ["plan", seqOf(run, "context-ready"), seqOf(run, "tool-call")],
      ["compose", seqOf(run, "step-finish"), seqOf(run, "step-finish", 1)],
      ["compose", seqOf(run, "step-finish", 1), seqOf(run, "step-finish", 2)],
    ]);
    const live = timeline(RUNS["fit-live-after-step-1"]);
    const open = live.rows.find((row) => row.key === "agent")?.segments.at(-1);
    expect([open?.kind, open?.startSeq, open?.endSeq]).toEqual([
      "read",
      seqOf(RUNS["fit-live-after-step-1"], "step-finish"),
      null,
    ]);
  });

  it("the agent lane: plan from context-ready to the first call, then a compose per step that writes", () => {
    const run = RUNS.fit;
    expect(segments(run, "agent").map((s) => [s.kind, s.startMs, s.endMs])).toEqual([
      ["plan", shown(run, "context-ready"), shown(run, "tool-call")],
      ["compose", shown(run, "step-finish"), shown(run, "step-finish", 1)],
      ["compose", shown(run, "step-finish", 1), shown(run, "step-finish", 2)],
    ]);
    expect(segments(run, "agent").map((s) => [s.startAtMs, s.endAtMs])).toEqual([
      [atMs(run, "context-ready"), atMs(run, "tool-call")],
      [atMs(run, "step-finish"), atMs(run, "step-finish", 1)],
      [atMs(run, "step-finish", 1), atMs(run, "step-finish", 2)],
    ]);
  });

  it("the plan is open from context-ready before step 1 starts, and keeps its start", () => {
    const run = RUNS.fit;
    const before = segments(run.slice(0, indexOf(run, "context-ready") + 1), "agent");
    expect(before).toEqual([
      expect.objectContaining({ kind: "plan", startMs: shown(run, "context-ready"), endMs: null }),
    ]);
    const started = segments(run.slice(0, indexOf(run, "step-start") + 1), "agent");
    expect(started).toEqual([
      expect.objectContaining({ kind: "plan", startMs: shown(run, "context-ready"), endMs: null }),
    ]);
    // A run that ended before step 1 shows the plan with no result.
    const cut: AgentEvent[] = [
      ...run.slice(0, indexOf(run, "context-ready") + 1),
      { type: "run-error", seq: 3, atMs: 1190, message: "stream ended" },
    ];
    expect(segments(cut, "agent")).toEqual([
      expect.objectContaining({ kind: "plan", endMs: null }),
    ]);
  });

  it("while live, the read after a finished step is open, and becomes the next step's in place", () => {
    const run = RUNS.fit;
    const agent = segments(RUNS["fit-live-after-step-1"], "agent");
    expect(agent.at(-1)).toMatchObject({
      kind: "read",
      endMs: null,
      startMs: shown(run, "step-finish"),
    });
    // Step 2 starts: the same bar, from the same start, still open and `read` while the step has
    // neither written nor called.
    const started = segments(run.slice(0, indexOf(run, "step-start", 1) + 1), "agent");
    expect(started.at(-1)).toMatchObject({
      kind: "read",
      endMs: null,
      startMs: shown(run, "step-finish"),
    });
    // Step 2 writes, then calls: `compose` from its first text, and still `compose`, open, after
    // the call, so the kind never goes back; it ends at the step's finish.
    for (const upTo of [indexOf(run, "text-delta", 1), indexOf(run, "tool-call", 3)]) {
      expect(segments(run.slice(0, upTo + 1), "agent").at(-1)).toMatchObject({
        kind: "compose",
        endMs: null,
        startMs: shown(run, "step-finish"),
      });
    }
    // At step 2's finish on `tool-calls` the compose closes there and a new open read starts.
    const reading = segments(run.slice(0, indexOf(run, "step-finish", 1) + 1), "agent");
    expect(reading.slice(-2)).toEqual([
      expect.objectContaining({
        kind: "compose",
        startMs: shown(run, "step-finish"),
        endMs: shown(run, "step-finish", 1),
      }),
      expect.objectContaining({ kind: "read", startMs: shown(run, "step-finish", 1), endMs: null }),
    ]);
    // Step 3 writes its answer: the open read becomes the compose at its first text.
    const writing = segments(run.slice(0, indexOf(run, "text-delta", 2) + 1), "agent");
    const composed = segments(run.slice(0, indexOf(run, "step-finish", 2) + 1), "agent");
    expect(writing.at(-1)).toMatchObject({
      kind: "compose",
      startMs: shown(run, "step-finish", 1),
      endMs: null,
    });
    expect(composed.at(-1)).toMatchObject({
      kind: "compose",
      startMs: shown(run, "step-finish", 1),
      endMs: shown(run, "step-finish", 2),
    });
  });

  it("a step that calls before it writes is a read up to its first call", () => {
    // fit-run with step 2's text taken out: step 2 calls with nothing written before.
    const run = RUNS.fit.filter((_, index) => index !== indexOf(RUNS.fit, "text-delta", 1));
    expect(segments(run, "agent").map((s) => [s.kind, s.startSeq, s.endSeq])).toEqual([
      ["plan", seqOf(run, "context-ready"), seqOf(run, "tool-call")],
      ["read", seqOf(run, "step-finish"), seqOf(run, "tool-call", 3)],
      ["compose", seqOf(run, "step-finish", 1), seqOf(run, "step-finish", 2)],
    ]);
  });

  it("a step that finishes with neither text nor a call is a compose to its finish", () => {
    const head = RUNS.fit.slice(0, indexOf(RUNS.fit, "step-start", 2) + 1);
    const at = head.at(-1)?.atMs ?? 0;
    const run: AgentEvent[] = [
      ...head,
      {
        type: "step-finish",
        seq: head.length,
        atMs: at + 100,
        step: 3,
        finishReason: "stop",
        usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
      },
    ];
    expect(segments(run, "agent").at(-1)).toMatchObject({
      kind: "compose",
      startMs: shown(run, "step-finish", 1),
      endMs: shown(run, "step-finish", 2),
    });
  });

  it("three concurrent calls pack into three lanes; a later call reuses the first free one", () => {
    const rows = timeline(RUNS.fit).rows.filter((row) => row.key.startsWith("tools-"));
    expect(rows.map((row) => [row.key, row.label, row.segments.map((s) => s.label)])).toEqual([
      ["tools-1", "tools", ["#1 get_roles", "#4 get_projects"]],
      ["tools-2", "", ["#2 get_skills"]],
      ["tools-3", "", ["#3 get_projects"]],
    ]);
    const run = RUNS.fit;
    expect(rows[1]?.segments[0]).toMatchObject({
      startMs: shown(run, "tool-call", 1),
      endMs: shown(run, "tool-result", 2),
      startAtMs: atMs(run, "tool-call", 1),
      endAtMs: atMs(run, "tool-result", 2),
      callId: "c2",
    });
  });

  it("a tool error ends its bar at the error's atMs and marks it", () => {
    const run = RUNS["tool-error"];
    expect(segments(run, "tools-1")[0]).toMatchObject({
      kind: "tool",
      startMs: shown(run, "tool-call"),
      endMs: shown(run, "tool-error"),
      endAtMs: atMs(run, "tool-error"),
      error: true,
    });
    expect(
      timeline(RUNS.fit)
        .rows.flatMap((row) => row.segments)
        .some((segment) => segment.error),
    ).toBe(false);
  });

  it("an open bar never ends, and a call in flight opens a new lane beside it", () => {
    const run = RUNS.fit.slice(0, indexOf(RUNS.fit, "tool-call", 1) + 1);
    const rows = timeline(run).rows.filter((row) => row.key.startsWith("tools-"));
    expect(rows.map((row) => row.segments.map((s) => s.endMs))).toEqual([[null], [null]]);
  });

  it("a draft_contact bar is hitl and ends at its approval-request", () => {
    const run = RUNS.contact;
    expect(segments(run, "tools-1")).toEqual([
      {
        kind: "hitl",
        startMs: shown(run, "tool-call"),
        endMs: shown(run, "approval-request"),
        startAtMs: atMs(run, "tool-call"),
        endAtMs: atMs(run, "approval-request"),
        startSeq: seqOf(run, "tool-call"),
        endSeq: seqOf(run, "approval-request"),
        label: "#1 draft_contact",
        callId: "k1",
        error: false,
      },
    ]);
  });

  it("events after run-finish are not on the timeline", () => {
    const approved = timeline(RUNS["contact-approved"]);
    expect(approved).toEqual(timeline(RUNS.contact));
    expect(approved.ticks.map((tick) => tick.type)).not.toContain("approval-response");
  });

  it("a refused run shows the gate row alone; an MCP run has no gate or context row", () => {
    expect(timeline(RUNS.refused).rows.map((row) => row.key)).toEqual(["gate"]);
    expect(timeline(RUNS.mcp).rows.map((row) => row.key)).toEqual(["tools-1"]);
  });

  it("the axis, on display time: max(1500, now × 1.12) while live, max(1000, total) once done", () => {
    const run = RUNS.fit;
    const at = (count: number): number => displayTimes(run.slice(0, count)).at(-1) ?? 0;
    expect(timeline(run.slice(0, 1))).toMatchObject({ live: true, nowMs: 0, axisMs: 1500 });
    const early = timeline(run.slice(0, 3));
    expect(early).toMatchObject({ live: true, nowMs: at(3), nowAtMs: 1180 });
    expect(early.axisMs).toBe(Math.max(1500, at(3) * 1.12));
    const late = timeline(RUNS["fit-live-in-step-3"]);
    const count = RUNS["fit-live-in-step-3"].length;
    expect(late).toMatchObject({ live: true, nowMs: at(count), nowAtMs: 4190 });
    expect(late.axisMs).toBeCloseTo(at(count) * 1.12, 9);
    // Done: the measured total moved as far as the last event was on display time.
    const end = at(run.length);
    expect(timeline(run)).toMatchObject({
      live: false,
      nowMs: end,
      nowAtMs: 6080,
      axisMs: end,
      totalMs: 6080,
      calls: 4,
    });
    const mcp = displayTimes(RUNS.mcp).at(-1) ?? 0;
    expect(timeline(RUNS.mcp)).toMatchObject({
      live: false,
      nowMs: mcp,
      axisMs: Math.max(1000, mcp),
      totalMs: 46,
    });
  });

  it("one tick per event of either channel, at its display time with its measured atMs", () => {
    const run = RUNS.fit;
    const times = displayTimes(run);
    expect(timeline(run).ticks).toEqual(
      run.map((e, index) => ({ ms: times[index], atMs: e.atMs, type: e.type, seq: e.seq })),
    );
    // The run state never holds the answer channel; bySeq merges it in seq order.
    const accepted = reduceAll(initialState(), run).events;
    expect(accepted.some((event) => event.type === "text-delta" || event.type === "block")).toBe(
      false,
    );
    expect(bySeq(accepted, [])).toBe(accepted);
  });

  it("carries run-finish's totalMs, and none before it or after a run-error", () => {
    expect(timeline(RUNS.fit).totalMs).toBe(6080);
    expect(timeline(RUNS.mcp).totalMs).toBe(46);
    expect(timeline(RUNS["fit-live-in-step-3"]).totalMs).toBeNull();
    expect(timeline(erroredRun()).totalMs).toBeNull();
    const errored = erroredRun();
    const end = displayTimes(errored).at(-1) ?? 0;
    expect(timeline(errored)).toMatchObject({ live: false, nowMs: end, nowAtMs: 2000 });
    expect(timeline(errored).axisMs).toBe(Math.max(1000, end));
  });

  it("is a function of the events alone: the same events give the same timeline", () => {
    // The pacer changes when events are applied, never their atMs. Applied one at a time or all at
    // once, the same events give the same numbers, display time included.
    let state = initialState();
    for (const event of RUNS.fit) state = reduceAll(state, [event]);
    const answer = RUNS.fit.filter(
      (event) => event.type === "text-delta" || event.type === "block",
    );
    expect(lanes(bySeq(state.events, answer))).toEqual(timeline(RUNS.fit));
    expect(lanes([])).toEqual({
      rows: [],
      ticks: [],
      nowMs: 0,
      nowAtMs: 0,
      axisMs: 1000,
      live: false,
      calls: 0,
      totalMs: null,
    });
  });
});
