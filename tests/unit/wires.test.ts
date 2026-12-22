import { describe, expect, it } from "vitest";
import agentConfig from "../sample-site/agent.config";
import { tokens } from "@/lib/motion/tokens";
import { createRunStore, type RunStore } from "@/lib/run/run-store";
import {
  acceptedSince,
  answerTicket,
  type Box,
  HELD_FRAME,
  heldProgress,
  type TicketSpec,
  ticketInput,
  ticketsFor,
  timeAt,
  type WireBoxes,
  wirePaths,
} from "@/lib/run/wires";
import { ContextCardIdSchema, type AgentEvent, type ToolName } from "@/lib/schema";
import {
  contactApproved,
  contactDenied,
  fitRun,
  indexOf,
  mcpRun,
  refusedRun,
} from "./helpers/runs";

// Durations, delays and easings are read from the tokens, never written here.

const words = agentConfig.ui.tickets;
const contextKeys = ContextCardIdSchema.options;
const toolNames = agentConfig.tools.map((tool) => tool.name);

function box(left: number, top: number, width: number, height: number): Box {
  return { left, top, right: left + width, bottom: top + height };
}

// A board at 1440 px: seven context cards on the left, the gate, agent and timeline in the middle,
// six tool cards on the right.
const BOXES: WireBoxes = {
  boardHeight: 840,
  barHeight: 52,
  context: contextKeys.map((key, index) => ({ key, box: box(24, 40 + index * 80, 220, 64) })),
  gate: box(400, 200, 500, 60),
  agent: box(400, 300, 500, 200),
  timeline: box(400, 520, 500, 180),
  tools: toolNames.map((tool, index) => ({ tool, box: box(1100, 40 + index * 90, 260, 70) })),
};

function numbers(d: string): number[] {
  return (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
}

function start(d: string): [number, number] {
  const [x = Number.NaN, y = Number.NaN] = numbers(d);
  return [x, y];
}

function end(d: string): [number, number] {
  const all = numbers(d);
  return [all.at(-2) ?? Number.NaN, all.at(-1) ?? Number.NaN];
}

function pathOf(key: string, layout: "desktop" | "tablet" = "desktop"): string {
  const path = wirePaths(BOXES, layout).find((wire) => wire.key === key);
  if (path === undefined) throw new Error(`no wire ${key}`);
  return path.d;
}

describe("the wires", () => {
  it("draws every wire on a desktop, in order: context, guard, tools, answer", () => {
    expect(wirePaths(BOXES, "desktop").map((wire) => wire.key)).toEqual([
      ...contextKeys.map((key) => `ctx-${key}`),
      "guard",
      ...toolNames.map((tool) => `tool-${tool}`),
      "answer",
    ]);
  });

  it("draws no context wires on a tablet and nothing on a phone", () => {
    expect(wirePaths(BOXES, "tablet").map((wire) => wire.key)).toEqual([
      "guard",
      ...toolNames.map((tool) => `tool-${tool}`),
      "answer",
    ]);
    expect(wirePaths(BOXES, "phone")).toEqual([]);
    expect(wirePaths({ ...BOXES, agent: null }, "desktop")).toEqual([]);
  });

  it("runs a context wire from the card's right edge to the agent's left edge, spread down it", () => {
    const agent = BOXES.agent;
    if (agent === null) throw new Error("the board has an agent");
    const height = agent.bottom - agent.top;
    contextKeys.forEach((key, index) => {
      const card = BOXES.context[index]?.box;
      if (card === undefined) throw new Error(`no card ${key}`);
      const d = pathOf(`ctx-${key}`);
      expect(start(d)).toEqual([card.right, (card.top + card.bottom) / 2]);
      const y = agent.top + height * (0.12 + (index * 0.76) / (contextKeys.length - 1));
      expect(end(d)[0]).toBe(agent.left);
      expect(end(d)[1]).toBeCloseTo(y, 2);
    });
  });

  it("curves horizontally, its control points half the distance out and at least 24 px", () => {
    const [x1, y1, c1x, c1y, c2x, c2y, x2, y2] = numbers(pathOf("tool-get_about"));
    expect(c1y).toBe(y1);
    expect(c2y).toBe(y2);
    expect(c1x).toBeCloseTo((x1 ?? 0) + Math.max(24, Math.abs((x2 ?? 0) - (x1 ?? 0)) / 2), 2);
    expect(c2x).toBeCloseTo((x2 ?? 0) - Math.max(24, Math.abs((x2 ?? 0) - (x1 ?? 0)) / 2), 2);
    const close: WireBoxes = {
      ...BOXES,
      tools: [{ tool: "get_about", box: box(910, 300, 100, 40) }],
    };
    const near = wirePaths(close, "tablet").find((wire) => wire.key === "tool-get_about");
    const [a = 0, , b = 0] = numbers(near?.d ?? "");
    expect(b - a).toBe(24);
  });

  it("leaves the agent's right edge for each tool card's left edge at its middle", () => {
    const agent = BOXES.agent;
    if (agent === null) throw new Error("the board has an agent");
    toolNames.forEach((tool, index) => {
      const card = BOXES.tools[index]?.box;
      if (card === undefined) throw new Error(`no card ${tool}`);
      const d = pathOf(`tool-${tool}`, "tablet");
      expect(start(d)[0]).toBe(agent.right);
      expect(start(d)[1]).toBeCloseTo(
        agent.top + (agent.bottom - agent.top) * (0.16 + index * 0.136),
        2,
      );
      expect(end(d)).toEqual([card.left, (card.top + card.bottom) / 2]);
    });
  });

  it("drops straight from the gate to the agent and from the timeline to the drawer's bar", () => {
    expect(pathOf("guard")).toBe("M650 260 L650 300");
    expect(pathOf("answer")).toBe(`M650 700 L650 ${BOXES.boardHeight - BOXES.barHeight}`);
  });
});

// Every ticket one run starts, as the component receives them from the store.
function ticketsOfRun(
  events: readonly AgentEvent[],
  store: RunStore = createRunStore(),
): TicketSpec[] {
  const specs: TicketSpec[] = [];
  const unsubscribe = store.subscribe((next, previous) => {
    const change = acceptedSince(next.run, previous.run);
    if (change === null) return;
    for (const event of change.accepted) {
      specs.push(...ticketsFor(event, next.run, words, contextKeys));
    }
  });
  for (const event of events) store.getState().apply(event);
  unsubscribe();
  return specs;
}

function kinds(specs: readonly TicketSpec[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const spec of specs) counts[spec.kind] = (counts[spec.kind] ?? 0) + 1;
  return counts;
}

describe("the tickets", () => {
  const run = fitRun();
  const specs = ticketsOfRun(run);

  it("starts one ticket per accepted event of the table, and seven context dots", () => {
    expect(kinds(specs)).toEqual({ question: 1, context: 7, call: 4, result: 4 });
  });

  it("gives each ticket its wire, colour, duration token and delay", () => {
    const question = specs.find((spec) => spec.kind === "question");
    expect(question).toMatchObject({
      wire: "guard",
      signal: "eval",
      duration: "ticket-short",
      delay: tokens.delay["after-gate-scan"],
      back: false,
      label: {
        tag: null,
        title: words.question,
        sub: "What kind of work has Robin done?",
      },
    });
    const context = specs.filter((spec) => spec.kind === "context");
    expect(context.map((spec) => spec.wire)).toEqual(contextKeys.map((key) => `ctx-${key}`));
    expect(context.map((spec) => spec.delay)).toEqual(
      contextKeys.map((_, index) => index * tokens.duration.stagger),
    );
    expect(
      context.every((spec) => spec.small && spec.label === null && spec.signal === "context"),
    ).toBe(true);
    for (const spec of specs.filter((ticket) => ticket.kind === "call")) {
      expect(spec).toMatchObject({
        duration: "ticket-call",
        signal: "tool",
        back: false,
        delay: 0,
      });
    }
    for (const spec of specs.filter((ticket) => ticket.kind === "result")) {
      expect(spec).toMatchObject({
        duration: "ticket-result",
        signal: "tool",
        back: true,
        delay: 0,
      });
    }
  });

  it("labels a call and its result with the call's number, the tool and the event's fields", () => {
    const calls = specs.filter((spec) => spec.kind === "call");
    expect(calls.map((spec) => spec.label)).toEqual([
      { tag: `#1 ${words.call}`, title: "get_roles", sub: "{role:solutions architect}" },
      { tag: `#2 ${words.call}`, title: "get_skills", sub: "{area:Architecture}" },
      { tag: `#3 ${words.call}`, title: "get_projects", sub: "{role:architect}" },
      {
        tag: `#4 ${words.call}`,
        title: "get_projects",
        sub: "{id:project-knowledge-base,detail:true}",
      },
    ]);
    const results = specs.filter((spec) => spec.kind === "result");
    expect(results.map((spec) => [spec.callId, spec.label?.tag, spec.label?.sub])).toEqual([
      ["c1", `#1 ${words.result}`, "1 role"],
      ["c3", `#3 ${words.result}`, "2 projects"],
      ["c2", `#2 ${words.result}`, "1 area · 6 skills"],
      ["c4", `#4 ${words.result}`, "1 project"],
    ]);
  });

  it("starts nothing for an event the reducer drops: a repeated result fires no second flight", () => {
    const store = createRunStore();
    ticketsOfRun(run, store);
    const repeat = run[indexOf(run, "tool-result")];
    if (repeat === undefined) throw new Error("fit-run has a result");
    expect(ticketsOfRun([repeat], store)).toEqual([]);
  });

  it("reports a new run as a restart and only appended events otherwise", () => {
    const store = createRunStore();
    const changes: { restarted: boolean; types: string[] }[] = [];
    const unsubscribe = store.subscribe((next, previous) => {
      const change = acceptedSince(next.run, previous.run);
      if (change !== null) {
        changes.push({ restarted: change.restarted, types: change.accepted.map((e) => e.type) });
      }
    });
    for (const event of run.slice(0, 3)) store.getState().apply(event);
    const again = run[0];
    if (again?.type !== "run-start") throw new Error("fit-run starts with run-start");
    store.getState().apply({ ...again, runId: `${again.runId}#2` });
    unsubscribe();
    expect(changes).toEqual([
      { restarted: true, types: ["run-start"] },
      { restarted: false, types: ["gate-result"] },
      { restarted: false, types: ["context-ready"] },
      { restarted: true, types: ["run-start"] },
    ]);
  });

  it("sends no question ticket when the gate refuses", () => {
    expect(ticketsOfRun(refusedRun()).filter((spec) => spec.kind === "question")).toEqual([]);
  });

  it("sends an MCP run's call and result and nothing else", () => {
    expect(kinds(ticketsOfRun(mcpRun()))).toEqual({ call: 1, result: 1 });
  });

  it("sends an approved draft out to draft_contact in its colour, after the status change", () => {
    const approved = ticketsOfRun(contactApproved()).filter(
      (spec) => spec.wire === "tool-draft_contact",
    );
    expect(approved.map((spec) => [spec.kind, spec.signal, spec.delay])).toEqual([
      ["call", "hitl", 0],
      ["call", "hitl", tokens.delay["after-status"]],
      ["result", "hitl", 0],
    ]);
    const denied = ticketsOfRun(contactDenied()).filter((spec) => spec.kind === "call");
    expect(denied).toHaveLength(1);
  });

  it("sends the answer ticket down the answer wire in the agent's colour", () => {
    expect(answerTicket(words)).toMatchObject({
      kind: "answer",
      wire: "answer",
      signal: "agent",
      duration: "ticket-answer",
      label: { tag: null, title: words.answer, sub: null },
    });
  });

  it("writes a call's input as compact JSON without quotes", () => {
    expect(ticketInput({ role: "solutions architect" })).toBe("{role:solutions architect}");
    expect(ticketInput({})).toBe("{}");
    expect(ticketInput(undefined)).toBe("");
  });
});

// The CSS easing at time fraction x, solved forward, to check the inverse against.
function easeAt(easing: string, x: number): number {
  const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = numbers(easing);
  const curve = (a: number, b: number, s: number): number =>
    3 * (1 - s) ** 2 * s * a + 3 * (1 - s) * s ** 2 * b + s ** 3;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 50; i += 1) {
    const s = (low + high) / 2;
    if (curve(x1, x2, s) < x) low = s;
    else high = s;
  }
  return curve(y1, y2, (low + high) / 2);
}

describe("the state route's held frame", () => {
  it("holds the open calls at 72, 50 and 30 % of their wires", () => {
    expect(HELD_FRAME).toEqual([0.72, 0.5, 0.3]);
    expect([0, 1, 2, 3].map(heldProgress)).toEqual([0.72, 0.5, 0.3, 0.3]);
  });

  it("finds the time at which the packet easing reaches a distance", () => {
    for (const progress of [0, 0.3, 0.5, 0.72, 1]) {
      const time = timeAt(tokens.easing.packet, progress);
      expect(time).toBeGreaterThanOrEqual(0);
      expect(time).toBeLessThanOrEqual(1);
      expect(easeAt(tokens.easing.packet, time)).toBeCloseTo(progress, 4);
    }
    expect(() => timeAt("linear", 0.5)).toThrow(RangeError);
  });
});

it("draws a wire for every tool the config lists", () => {
  const names: readonly ToolName[] = toolNames;
  expect(wirePaths(BOXES, "desktop").filter((wire) => wire.key.startsWith("tool-"))).toHaveLength(
    names.length,
  );
});
