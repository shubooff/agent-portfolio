import { describe, expect, it } from "vitest";
import { tokens } from "@/lib/motion/tokens";
import {
  COSTS,
  costTable,
  createInstantPacer,
  createPacer,
  GAP_CAP_MS,
  MIN_SPAN_MS,
  HOLDS,
  type Release,
  ZERO_COSTS,
} from "@/lib/replay/pacer";
import { displayTimes } from "@/lib/run/display";
import { AgentEventSchema, ContextCardIdSchema, type AgentEvent } from "@/lib/schema";
import { fitRun, indexOf, mcpRun } from "./helpers/runs";

// Each expected cost is a sum of the motion tokens the pacer reads, so retuning a token needs no
// edit here.

const d = tokens.duration;
const CONTEXT_WIRES = ContextCardIdSchema.options.length;

const desktop = costTable({ layout: "desktop", reducedMotion: false });
const tablet = costTable({ layout: "tablet", reducedMotion: false });
const phone = costTable({ layout: "phone", reducedMotion: false });

function at(atMs: number): AgentEvent {
  return AgentEventSchema.parse({ type: "step-start", seq: 0, atMs, step: 1 });
}

function textDelta(atMs: number): AgentEvent {
  return AgentEventSchema.parse({ type: "text-delta", seq: 0, atMs, text: "x" });
}

function finish(atMs: number): AgentEvent {
  const recorded = fitRun().find((event) => event.type === "step-finish");
  return AgentEventSchema.parse({ ...recorded, atMs });
}

function holdOf(type: AgentEvent["type"]): number {
  return (HOLDS as Readonly<Partial<Record<AgentEvent["type"], number>>>)[type] ?? 0;
}

describe("the cost table", () => {
  it("covers every event type of the union", () => {
    expect(Object.keys(COSTS).toSorted()).toEqual(
      AgentEventSchema.options.map((option) => option.shape.type.value).toSorted(),
    );
  });

  it("on a desktop, each cost is the sum of its tokens", () => {
    expect(desktop["run-start"]).toEqual({ first: d.dim, later: d.dim, hold: holdOf("run-start") });
    expect(desktop["gate-result"].first).toBe(d["gate-scan"] + d["ticket-short"]);
    expect(desktop["context-ready"].first).toBe(
      d["ticket-short"] + (CONTEXT_WIRES - 1) * d.stagger,
    );
    expect(desktop["tool-call"].first).toBe(d["ticket-call"]);
    expect(desktop["tool-result"].first).toBe(d["ticket-result"]);
    for (const type of [
      "step-start",
      "tool-error",
      "step-finish",
      "approval-request",
      "eval-result",
      "run-error",
    ] as const) {
      expect(desktop[type], type).toEqual({ first: d.status, later: d.status, hold: holdOf(type) });
    }
    // An approved draft's call ticket flies after the status change, so the outcome waits for it to
    // land.
    expect(desktop["approval-response"]).toEqual({
      first: d.status + d["ticket-call"],
      later: d.status + d["ticket-call"],
      hold: 0,
    });
    expect(desktop["text-delta"]).toEqual({ first: 0, later: 0, hold: 0 });
    expect(desktop.block).toEqual({
      first: d["ticket-answer"] + d["card-land"],
      later: d.stagger,
      hold: 0,
    });
    expect(desktop["run-finish"].first).toBe(d.drawer);
  });

  it("on a tablet, the context wires are not drawn: their ticket is a hold", () => {
    expect(tablet["context-ready"].first).toBe(d.hold);
    expect(tablet["gate-result"]).toEqual(desktop["gate-result"]);
    expect(tablet["tool-call"]).toEqual(desktop["tool-call"]);
    expect(tablet.block).toEqual(desktop.block);
    expect(tablet["approval-response"]).toEqual(desktop["approval-response"]);
  });

  it("on a phone, no wire is drawn: every ticket is a hold, the other motion stays", () => {
    expect(phone["gate-result"].first).toBe(d["gate-scan"] + d.hold);
    expect(phone["context-ready"].first).toBe(d.hold);
    expect(phone["tool-call"].first).toBe(d.hold);
    expect(phone["tool-result"].first).toBe(d.hold);
    expect(phone.block.first).toBe(d["card-land"] + d.hold);
    expect(phone["approval-response"].first).toBe(d.status + d.hold);
    expect(phone["run-finish"]).toEqual(desktop["run-finish"]);
  });

  it("the holds are run-start 600, step-start 1000, eval-result 400, nothing else", () => {
    expect(HOLDS).toEqual({ "run-start": 600, "step-start": 1000, "eval-result": 400 });
    for (const layout of ["desktop", "tablet", "phone"] as const) {
      const table = costTable({ layout, reducedMotion: false });
      for (const [type, entry] of Object.entries(table)) {
        expect(entry.hold, `${layout} ${type}`).toBe(holdOf(type as AgentEvent["type"]));
      }
    }
  });

  it("under reduced motion every cost and every hold is zero, at every width", () => {
    for (const layout of ["desktop", "tablet", "phone"] as const) {
      const table = costTable({ layout, reducedMotion: true });
      for (const cost of Object.values(table))
        expect(cost).toEqual({ first: 0, later: 0, hold: 0 });
    }
    expect(ZERO_COSTS).toEqual(costTable({ layout: "phone", reducedMotion: true }));
  });
});

describe("the pacer", () => {
  it("the first event waits nothing", () => {
    expect(createPacer().next(at(5000))).toBe(0);
  });

  it("the recorded gap wins when it is longer than the previous event's cost", () => {
    const pacer = createPacer({ costs: desktop });
    pacer.next(textDelta(0));
    expect(pacer.next(at(700))).toBe(700);
  });

  it("the previous event's cost wins when it is longer than the recorded gap and its hold", () => {
    const pacer = createPacer({ costs: desktop });
    pacer.next(finish(0));
    expect(pacer.next(at(10))).toBe(d.status);
  });

  it("the previous event's hold wins when it is longer than its cost and the recorded gap", () => {
    const pacer = createPacer({ costs: desktop });
    pacer.next(at(0));
    expect(pacer.next(finish(700))).toBe(HOLDS["step-start"]);
    pacer.reset();
    pacer.next(at(0));
    expect(pacer.next(finish(1300))).toBe(1300);
  });

  it("the gap is capped, and the cap is 1.6 s", () => {
    expect(GAP_CAP_MS).toBe(1600);
    const pacer = createPacer({ costs: ZERO_COSTS });
    pacer.next(at(0));
    expect(pacer.next(at(4000))).toBe(GAP_CAP_MS);
  });

  it("a negative gap counts as zero", () => {
    const pacer = createPacer({ costs: ZERO_COSTS });
    pacer.next(at(500));
    expect(pacer.next(at(100))).toBe(0);
  });

  it("speed divides the whole wait, the hold included, and never the trace", () => {
    const pacer = createPacer({ costs: desktop, speed: 2 });
    const event = finish(0);
    pacer.next(event);
    expect(pacer.next(at(900))).toBe(450);
    expect(event.atMs).toBe(0);
    expect(pacer.next(finish(910))).toBe(HOLDS["step-start"] / 2);
  });

  it("tells its listener each wait as it decides it, from the last event to the next", () => {
    const releases: Release[] = [];
    const pacer = createPacer({ costs: desktop, onSchedule: (release) => releases.push(release) });
    const run = fitRun();
    const waits = run.map((event) => pacer.next(event));
    const times = displayTimes(run);
    // The first event waits for nothing, so it is not a release between two events. Releases are on
    // display time and carry the measured atMs.
    expect(releases).toHaveLength(run.length - 1);
    releases.forEach((release, index) => {
      expect(release).toEqual({
        fromMs: times[index],
        toMs: times[index + 1],
        fromAtMs: run[index]?.atMs,
        toAtMs: run[index + 1]?.atMs,
        waitMs: waits[index + 1],
      });
    });
  });

  it("an event that ends a short span waits until it has played 520 ms", () => {
    const run = mcpRun();
    const pacer = createPacer({ costs: ZERO_COSTS });
    const waits = run.map((event) => pacer.next(event));
    // The MCP run's 41 ms call has no cost here, so its result waits the minimum.
    expect(waits[indexOf(run, "tool-result")]).toBe(MIN_SPAN_MS);
  });

  it("refuses a speed or a cap it cannot use", () => {
    expect(() => createPacer({ speed: 0 })).toThrow(RangeError);
    expect(() => createPacer({ speed: Number.POSITIVE_INFINITY })).toThrow(RangeError);
    expect(() => createPacer({ gapCapMs: -1 })).toThrow(RangeError);
  });

  it("the first block pays the answer ticket; later blocks one stagger each", () => {
    const run = fitRun();
    const pacer = createPacer({ costs: desktop, gapCapMs: 0 });
    const waits = run.map((event) => pacer.next(event));
    const first = indexOf(run, "block");
    expect(waits[first + 1]).toBe(d["ticket-answer"] + d["card-land"]);
    expect(waits[first + 2]).toBe(d.stagger);
  });

  it("reset forgets the previous event and the types seen", () => {
    const pacer = createPacer({ costs: desktop, gapCapMs: 0 });
    const run = fitRun();
    for (const event of run) pacer.next(event);
    pacer.reset();
    expect(pacer.next(run[0] as AgentEvent)).toBe(0);
  });

  it("over the main run, every wait is the longest of the cost, the capped gap and the hold", () => {
    const run = fitRun();
    const pacer = createPacer({ costs: desktop });
    const seen = new Set<AgentEvent["type"]>();
    let previousCost = 0;
    let previousHold = 0;
    run.forEach((event, index) => {
      const wait = pacer.next(event);
      const previous = run[index - 1];
      if (previous === undefined) {
        expect(wait).toBe(0);
      } else {
        const gap = Math.min(event.atMs - previous.atMs, GAP_CAP_MS);
        expect(wait, `event ${index}`).toBe(Math.max(previousCost, gap, previousHold));
      }
      const entry = desktop[event.type];
      previousCost = seen.has(event.type) ? entry.later : entry.first;
      previousHold = holdOf(event.type);
      seen.add(event.type);
    });
  });

  it("under reduced motion a wait is the capped gap alone, with no cost and no hold", () => {
    const run = fitRun();
    const pacer = createPacer({ costs: costTable({ layout: "desktop", reducedMotion: true }) });
    run.forEach((event, index) => {
      const previous = run[index - 1];
      const wait = pacer.next(event);
      const gap = previous === undefined ? 0 : Math.min(event.atMs - previous.atMs, GAP_CAP_MS);
      // An event that ends a short span may wait longer, to reach the span's minimum. The exact
      // figure is in tests/unit/display.test.ts.
      const ends = ["gate-result", "context-ready", "tool-result", "tool-error"].includes(
        event.type,
      );
      if (ends) expect(wait, `event ${index}`).toBeGreaterThanOrEqual(gap);
      else expect(wait, `event ${index}`).toBe(gap);
    });
  });

  it("the instant pacer, the state route's, waits nothing at all", () => {
    const pacer = createInstantPacer();
    expect(fitRun().map((event) => pacer.next(event))).toEqual(fitRun().map(() => 0));
  });
});
