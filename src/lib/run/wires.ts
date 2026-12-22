import { tokens } from "@/lib/motion/tokens";
import type { Layout } from "@/lib/replay/pacer";
import type { AgentEvent, ContextCardId, ToolName } from "@/lib/schema";
import { callNumber } from "./selectors";
import type { RunState } from "./state";

// The wires' geometry and the tickets that travel them, as pure functions. `Wires.tsx` measures the
// cards and passes their boxes in.

// Relative to the board's top-left corner, in CSS pixels.
export type Box = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
};

export type WireBoxes = {
  // The answer wire ends at the top of the closed drawer's bar.
  readonly boardHeight: number;
  readonly barHeight: number;
  readonly context: readonly { readonly key: ContextCardId; readonly box: Box }[];
  readonly gate: Box | null;
  readonly agent: Box | null;
  readonly timeline: Box | null;
  readonly tools: readonly { readonly tool: ToolName; readonly box: Box }[];
};

export type WireKey = `ctx-${ContextCardId}` | "guard" | `tool-${ToolName}` | "answer";

export type WirePath = { readonly key: WireKey; readonly d: string };

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function point(x: number, y: number): string {
  return `${round(x)} ${round(y)}`;
}

// A horizontal cubic whose control points sit half the distance out, at least 24 px.
function horizontal(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(24, Math.abs(x2 - x1) * 0.5);
  return `M${point(x1, y1)} C${point(x1 + dx, y1)}, ${point(x2 - dx, y2)}, ${point(x2, y2)}`;
}

function straight(x1: number, y1: number, x2: number, y2: number): string {
  return `M${point(x1, y1)} L${point(x2, y2)}`;
}

function middle(box: Box): { x: number; y: number } {
  return { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
}

// The context wires meet the agent's left edge spread over 12 % to 88 % of its height. The tool
// wires leave its right edge from 16 % down, 13.6 % apart, which fits six tools.
export function wirePaths(boxes: WireBoxes, layout: Layout): readonly WirePath[] {
  const agent = boxes.agent;
  if (layout === "phone" || agent === null) return [];
  const height = agent.bottom - agent.top;
  const paths: WirePath[] = [];
  if (layout === "desktop") {
    const last = Math.max(1, boxes.context.length - 1);
    boxes.context.forEach(({ key, box }, index) => {
      const y = agent.top + height * (0.12 + (index * 0.76) / last);
      paths.push({
        key: `ctx-${key}`,
        d: horizontal(box.right, middle(box).y, agent.left, y),
      });
    });
  }
  if (boxes.gate !== null) {
    paths.push({
      key: "guard",
      d: straight(middle(boxes.gate).x, boxes.gate.bottom, middle(agent).x, agent.top),
    });
  }
  boxes.tools.forEach(({ tool, box }, index) => {
    const y = agent.top + height * (0.16 + index * 0.136);
    paths.push({ key: `tool-${tool}`, d: horizontal(agent.right, y, box.left, middle(box).y) });
  });
  if (boxes.timeline !== null) {
    const x = middle(boxes.timeline).x;
    paths.push({
      key: "answer",
      d: straight(x, boxes.timeline.bottom, x, boxes.boardHeight - boxes.barHeight),
    });
  }
  return paths;
}

// The events one state change added, or the whole log when a new run replaced it. Null when the log
// did not change, so a repeated result starts no second ticket.
export function acceptedSince(
  next: RunState,
  previous: RunState,
): { readonly accepted: readonly AgentEvent[]; readonly restarted: boolean } | null {
  const events = next.events;
  const before = previous.events;
  if (events === before) return null;
  const appended =
    next.runId === previous.runId &&
    events.length > before.length &&
    (before.length === 0 || events[before.length - 1] === before.at(-1));
  return appended
    ? { accepted: events.slice(before.length), restarted: false }
    : { accepted: events, restarted: true };
}

// The colour of a ticket and its lit wire.
export type TicketSignal = "eval" | "context" | "tool" | "hitl" | "agent";

export type TicketKind = "question" | "context" | "call" | "result" | "answer";

export type TicketDuration = "ticket-short" | "ticket-call" | "ticket-result" | "ticket-answer";

export type TicketLabel = {
  // `#1 CALL` or `#1 RESULT`. Null for the question and answer tickets.
  readonly tag: string | null;
  readonly title: string;
  readonly sub: string | null;
};

export type TicketSpec = {
  readonly kind: TicketKind;
  readonly wire: WireKey;
  readonly signal: TicketSignal;
  readonly duration: TicketDuration;
  // Milliseconds before the ticket leaves.
  readonly delay: number;
  // A returning ticket travels its wire backwards.
  readonly back: boolean;
  readonly small: boolean;
  readonly label: TicketLabel | null;
  // Lets a result end its call's held ticket.
  readonly callId: string | null;
};

export type TicketWords = {
  readonly question: string;
  readonly answer: string;
  readonly call: string;
  readonly result: string;
};

// Compact JSON without the quotes: `{role:solutions architect}`.
export function ticketInput(input: unknown): string {
  const json = JSON.stringify(input);
  return json === undefined ? "" : json.replace(/"/g, "");
}

function signalOf(tool: ToolName): TicketSignal {
  return tool === "draft_contact" ? "hitl" : "tool";
}

function tag(run: RunState, callId: string, word: string): string {
  const n = callNumber(run, callId);
  return n === null ? word : `#${n} ${word}`;
}

// The tickets one accepted event starts, given the run state after it.
export function ticketsFor(
  event: AgentEvent,
  run: RunState,
  words: TicketWords,
  contextKeys: readonly ContextCardId[],
): readonly TicketSpec[] {
  switch (event.type) {
    case "gate-result":
      if (event.verdict !== "pass") return [];
      return [
        {
          kind: "question",
          wire: "guard",
          signal: "eval",
          duration: "ticket-short",
          delay: tokens.delay["after-gate-scan"],
          back: false,
          small: false,
          label: { tag: null, title: words.question, sub: run.prompt },
          callId: null,
        },
      ];
    case "context-ready":
      return contextKeys.map((key, index) => ({
        kind: "context",
        wire: `ctx-${key}`,
        signal: "context",
        duration: "ticket-short",
        delay: index * tokens.duration.stagger,
        back: false,
        small: true,
        label: null,
        callId: null,
      }));
    case "tool-call":
      return [
        {
          kind: "call",
          wire: `tool-${event.tool}`,
          signal: signalOf(event.tool),
          duration: "ticket-call",
          delay: 0,
          back: false,
          small: false,
          label: {
            tag: tag(run, event.callId, words.call),
            title: event.tool,
            sub: ticketInput(event.input),
          },
          callId: event.callId,
        },
      ];
    case "tool-result":
      return [
        {
          kind: "result",
          wire: `tool-${event.tool}`,
          signal: signalOf(event.tool),
          duration: "ticket-result",
          delay: 0,
          back: true,
          small: false,
          label: {
            tag: tag(run, event.callId, words.result),
            title: event.tool,
            sub: event.summary,
          },
          callId: event.callId,
        },
      ];
    // An approved draft goes out to `draft_contact` once the card has changed.
    case "approval-response": {
      const call = run.calls[event.callId];
      if (!event.approved || call === undefined) return [];
      return [
        {
          kind: "call",
          wire: `tool-${call.tool}`,
          signal: signalOf(call.tool),
          duration: "ticket-call",
          delay: tokens.delay["after-status"],
          back: false,
          small: false,
          label: { tag: tag(run, event.callId, words.call), title: call.tool, sub: null },
          callId: event.callId,
        },
      ];
    }
    default:
      return [];
  }
}

export function answerTicket(words: TicketWords): TicketSpec {
  return {
    kind: "answer",
    wire: "answer",
    signal: "agent",
    duration: "ticket-answer",
    delay: 0,
    back: false,
    small: false,
    label: { tag: null, title: words.answer, sub: null },
    callId: null,
  };
}

// Only a run's first card starts the answer ticket.
export type AnswerCards = { readonly runId: string | null; readonly cards: readonly unknown[] };

export function firstCard(next: AnswerCards, previous: AnswerCards): boolean {
  return next.cards.length > 0 && (previous.runId !== next.runId || previous.cards.length === 0);
}

// Where the test state route holds the tickets of open calls, as fractions of their wires.
export const HELD_FRAME = [0.72, 0.5, 0.3] as const;

export function heldProgress(index: number): number {
  return HELD_FRAME[Math.min(Math.max(0, index), HELD_FRAME.length - 1)] ?? HELD_FRAME[0];
}

function bezier(a: number, b: number, s: number): number {
  const r = 1 - s;
  return 3 * r * r * s * a + 3 * r * s * s * b + s * s * s;
}

// The fraction of a ticket's duration at which an easing reaches `progress`, found by bisection on
// the curve. A held ticket's `currentTime` is this times its duration.
export function timeAt(easing: string, progress: number): number {
  const match = /^cubic-bezier\(([^)]*)\)$/.exec(easing.trim());
  const values = match?.[1]?.split(",").map(Number) ?? [];
  const [x1, y1, x2, y2] = values;
  if (
    values.length !== 4 ||
    x1 === undefined ||
    y1 === undefined ||
    x2 === undefined ||
    y2 === undefined ||
    values.some((value) => !Number.isFinite(value))
  ) {
    throw new RangeError(`timeAt: '${easing}' is not a cubic-bezier easing`);
  }
  const target = Math.min(1, Math.max(0, progress));
  let low = 0;
  let high = 1;
  for (let i = 0; i < 40; i += 1) {
    const s = (low + high) / 2;
    if (bezier(y1, y2, s) < target) low = s;
    else high = s;
  }
  return bezier(x1, x2, (low + high) / 2);
}
