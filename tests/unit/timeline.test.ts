import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TimelineView } from "@/components/board/TimelineView";
import { displayTimes } from "@/lib/run/display";
import { bySeq, lanes } from "@/lib/run/lanes";
import { reduceAll } from "@/lib/run/reducer";
import { initialState } from "@/lib/run/state";
import { atStage, type DrawnSegment, drawTimeline } from "@/lib/run/timeline";
import type { AgentEvent } from "@/lib/schema";
import agentConfig from "../sample-site/agent.config";
import { contactRun, fitRun, indexOf, mcpRun, refusedRun, toolErrorRun } from "./helpers/runs";

// Bars are on display time. Every word and accessible name is measured time, checked against the
// fixture's recorded `atMs`.

const IDLE = "no run yet";

function accepted(events: readonly AgentEvent[]): readonly AgentEvent[] {
  return reduceAll(initialState(), events).events;
}

// The run's own events and the answer channel's, in seq order.
function drawn(events: readonly AgentEvent[]): ReturnType<typeof drawTimeline> {
  const answer = events.filter((event) => event.type === "text-delta" || event.type === "block");
  return drawTimeline(lanes(bySeq(accepted(events), answer)), IDLE);
}

function segmentsOf(view: ReturnType<typeof drawTimeline>): readonly DrawnSegment[] {
  return view.rows.flatMap((row) => row.segments);
}

function texts(segment: DrawnSegment | undefined): readonly string[] {
  return segment?.texts.map(({ text }) => text) ?? [];
}

function named(view: ReturnType<typeof drawTimeline>, prefix: string): DrawnSegment | undefined {
  return segmentsOf(view).find((segment) => segment.name.startsWith(prefix));
}

// The main run paused at its third call.
const RUNNING = fitRun().slice(0, indexOf(fitRun(), "tool-call", 2) + 1);

describe("drawTimeline()", () => {
  it("with no run: the idle meta, no rows and the live axis at zero", () => {
    expect(drawTimeline(lanes([]), IDLE)).toEqual({
      empty: true,
      live: false,
      meta: IDLE,
      rows: [],
      eventsLabel: "events",
      ticks: [],
      axisMs: 1500,
      nowMs: 0,
      now: 0,
    });
  });

  it("while live: the meta counts measured time, and open bars carry no time", () => {
    const view = drawn(RUNNING);
    expect(view).toMatchObject({ empty: false, live: true, meta: "running · 2.4 s" });
    expect(view.rows.map((row) => [row.key, row.label])).toEqual([
      ["gate", "gate"],
      ["context", "context"],
      ["agent", "agent"],
      ["tools-1", "tools"],
      ["tools-2", ""],
      ["tools-3", ""],
    ]);
    expect(segmentsOf(view).map((segment) => segment.name)).toEqual([
      "pass · 840 ms (t 0–840 ms)",
      "context · 340 ms (t 840–1180 ms)",
      "plan · 1.2 s (t 1180–2400 ms)",
      "#1 get_roles · open (t 2400–2420 ms)",
      "#2 get_skills · open (t 2410–2420 ms)",
      "#3 get_projects · open (t 2420–2420 ms)",
    ]);
    expect(texts(named(view, "pass"))).toEqual(["pass · 840 ms", "pass"]);
    expect(texts(named(view, "plan"))).toEqual(["plan · 1.2 s", "plan"]);
    expect(texts(named(view, "#1"))).toEqual(["#1 get_roles", "#1"]);
    expect(named(view, "#1")).toMatchObject({ open: true, error: false, kind: "tool" });
  });

  it("places every bar on display time and every number on measured time", () => {
    const run = fitRun();
    const times = displayTimes(run);
    const view = drawn(run);
    const shown = (type: AgentEvent["type"], nth = 0): number =>
      times[indexOf(run, type, nth)] ?? Number.NaN;
    expect(named(view, "context")).toMatchObject({
      startMs: shown("gate-result"),
      spanMs: shown("context-ready") - shown("gate-result"),
    });
    // The context took 340 ms but is drawn for at least 520 ms. Its words still say 340 ms.
    expect(named(view, "context")?.spanMs).toBeGreaterThanOrEqual(520);
    expect(texts(named(view, "context"))[0]).toBe("context · 340 ms");
    // Each call is drawn from its call to its result on display time and measured by their atMs.
    expect(named(view, "#1 ")).toMatchObject({
      startMs: shown("tool-call"),
      spanMs: shown("tool-result") - shown("tool-call"),
      name: "#1 get_roles · 380 ms (t 2400–2780 ms)",
    });
    const end = times.at(-1) ?? 0;
    expect(view).toMatchObject({ meta: "4 calls · 6.1 s", axisMs: end, nowMs: end, now: 1 });
  });

  it("a bar's texts, longest first: label and time, label, first word", () => {
    const view = drawn(fitRun());
    expect(named(view, "#4 ")?.texts).toEqual([
      { fit: "full", text: "#4 get_projects · 260 ms" },
      { fit: "label", text: "#4 get_projects" },
      { fit: "short", text: "#4" },
    ]);
    // The first compose is step 2's, which writes, then calls.
    expect(named(view, "compose")?.texts).toEqual([
      { fit: "full", text: "compose · 1.2 s" },
      { fit: "label", text: "compose" },
    ]);
  });

  it("an error and an unanswered call when the run ended are marked, with no time shown", () => {
    const errored = drawn(toolErrorRun());
    const marked = segmentsOf(errored).filter((segment) => segment.error);
    expect(marked).toHaveLength(1);
    expect(marked[0]?.name).toMatch(/ · error \(t \d+–\d+ ms\)$/);

    const head = fitRun().slice(0, indexOf(fitRun(), "tool-call") + 1);
    const failed: AgentEvent[] = [
      ...head,
      { type: "run-error", seq: head.length, atMs: 2500, message: "stream ended" },
    ];
    const view = drawn(failed);
    expect(view.live).toBe(false);
    expect(named(view, "#1 ")).toMatchObject({
      open: false,
      error: true,
      name: "#1 get_roles · no result (t 2400–2500 ms)",
    });
    expect(texts(named(view, "#1 "))).toEqual(["#1 get_roles", "#1"]);
    expect(view.meta).toBe("1 call · 2.5 s");
  });

  it("an open gate is named gate; a refused run shows the gate alone; MCP no gate", () => {
    expect(segmentsOf(drawn(fitRun().slice(0, 1))).map((s) => s.name)).toEqual([
      "gate · open (t 0–0 ms)",
    ]);
    expect(drawn(refusedRun()).rows.map((row) => row.key)).toEqual(["gate"]);
    expect(drawn(mcpRun()).rows.map((row) => row.key)).toEqual(["tools-1"]);
    expect(named(drawn(contactRun()), "#1 draft_contact")).toMatchObject({ kind: "hitl" });
  });

  it("ticks every event at its display time, titled with its measured atMs", () => {
    const run = fitRun();
    const view = drawn(run);
    const times = displayTimes(run);
    expect(view.ticks.map((tick) => tick.ms)).toEqual(times);
    expect(view.ticks[2]).toMatchObject({ signal: "context", title: "1180 ms · context-ready" });
    expect(view.ticks.some((tick) => tick.open)).toBe(false);
    expect(drawn(RUNNING).ticks.at(-1)?.open).toBe(true);
  });
});

describe("atStage()", () => {
  it("moves the shown time, the axis and the measured meta between two events, never back", () => {
    const live = lanes(accepted(RUNNING));
    const moved = atStage(live, { ms: live.nowMs + 400, atMs: live.nowAtMs + 5 });
    expect(moved).toMatchObject({
      nowMs: live.nowMs + 400,
      nowAtMs: live.nowAtMs + 5,
      axisMs: (live.nowMs + 400) * 1.12,
    });
    expect(drawTimeline(moved, IDLE).meta).toBe("running · 2.4 s");
    // Unchanged for a time at or before the last event, a measured time below it, or a finished
    // run.
    expect(atStage(live, { ms: live.nowMs, atMs: 0 })).toBe(live);
    expect(atStage(live, null)).toBe(live);
    expect(atStage(live, { ms: live.nowMs + 1, atMs: 0 }).nowAtMs).toBe(live.nowAtMs);
    const done = lanes(accepted(fitRun()));
    expect(atStage(done, { ms: done.nowMs + 400, atMs: done.nowAtMs + 400 })).toBe(done);
  });

  it("an open bar grows to the shown time", () => {
    const live = lanes(accepted(RUNNING));
    const view = drawTimeline(atStage(live, { ms: live.nowMs + 300, atMs: live.nowAtMs }), IDLE);
    const first = named(view, "#1 ");
    expect((first?.startMs ?? 0) + (first?.spanMs ?? 0)).toBe(live.nowMs + 300);
  });
});

// The view renders each bar's times and its texts' lengths, so the CSS can place the bar and choose
// which words fit.
describe("TimelineView", () => {
  it("renders the bars' times and words, the events row, and no axis", () => {
    const run = fitRun();
    const view = drawn(run);
    const times = displayTimes(run);
    const html = renderToStaticMarkup(
      createElement(TimelineView, { ui: agentConfig.ui.timeline, view }),
    );
    const end = times.at(-1) ?? 0;
    expect(html).toContain(`style="--axis:${end};--now:${end}"`);
    const call = times[indexOf(run, "tool-call", 3)] ?? 0;
    const result = times[indexOf(run, "tool-result", 3)] ?? 0;
    expect(html).toContain(
      `title="#4 get_projects · 260 ms (t 3900–4160 ms)" aria-label="#4 get_projects · 260 ms (t 3900–4160 ms)" style="--s:${call};--d:${result - call};--n1:24;--n2:15;--n3:2"`,
    );
    expect(html).toContain(
      '<span class="seg__t" data-fit="full">#4 get_projects · 260 ms</span><span class="seg__t" data-fit="label">#4 get_projects</span><span class="seg__t" data-fit="short">#4</span>',
    );
    expect(html).toContain('data-lane="events"');
    expect(html).not.toContain("run__axis");
    expect(html.match(/class="run__grid"/g)).toHaveLength(3);
  });

  it("renders the empty sentence with no run", () => {
    const html = renderToStaticMarkup(
      createElement(TimelineView, {
        ui: agentConfig.ui.timeline,
        view: drawTimeline(lanes([]), IDLE),
      }),
    );
    expect(html).toContain(agentConfig.ui.timeline.empty);
    expect(html).not.toContain("seg");
  });
});
