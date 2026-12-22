import { tokens } from "@/lib/motion/tokens";
import type { AgentEvent, AgentEventType } from "@/lib/schema";
import { CONTEXT_CARD_IDS } from "@/lib/schema/limits";

// Decides when each event is applied, never what it says: every time and count on screen stays the
// measured one. The waits, summed, are the display time the run timeline is drawn on.

// A longer gap between two recorded events is cut to this.
export const GAP_CAP_MS = 1600;

// The least time each of these events stays on stage. The rest hold nothing, because a hold over a
// tiny recorded gap only freezes the timeline's clock.
export const HOLDS = {
  "run-start": 600,
  "step-start": 1000,
  "eval-result": 400,
} as const satisfies Readonly<Partial<Record<AgentEventType, number>>>;

type Duration = keyof typeof tokens.duration;

// The wires a ticket travels. Which of them are drawn depends on the width.
type Wire = "guard" | "context" | "tool" | "answer";

export type Layout = "desktop" | "tablet" | "phone";

type Cost = {
  // Motion that plays at every width.
  readonly motion: readonly Duration[];
  // A ticket on a wire. Where the wire is not drawn, the `hold` duration replaces the whole ticket.
  readonly ticket?: {
    readonly wire: Wire;
    readonly duration: Duration;
    // Added for each context wire after the first, because their dots are staggered.
    readonly perExtraContextWire?: Duration;
  };
  // The cost of a second and later event of the same type. The first card rides the answer ticket,
  // and later cards land one stagger apart.
  readonly later?: readonly Duration[];
};

// How long the animation each event starts takes, as a sum of motion tokens.
export const COSTS = {
  "run-start": { motion: ["dim"] },
  "gate-result": { motion: ["gate-scan"], ticket: { wire: "guard", duration: "ticket-short" } },
  "context-ready": {
    motion: [],
    ticket: { wire: "context", duration: "ticket-short", perExtraContextWire: "stagger" },
  },
  "step-start": { motion: ["status"] },
  "tool-call": { motion: [], ticket: { wire: "tool", duration: "ticket-call" } },
  "tool-result": { motion: [], ticket: { wire: "tool", duration: "ticket-result" } },
  "tool-error": { motion: ["status"] },
  "step-finish": { motion: ["status"] },
  "approval-request": { motion: ["status"] },
  // An approved call sends its ticket after the status change, so the outcome waits for it to land.
  "approval-response": { motion: ["status"], ticket: { wire: "tool", duration: "ticket-call" } },
  "text-delta": { motion: [] },
  block: {
    motion: ["card-land"],
    ticket: { wire: "answer", duration: "ticket-answer" },
    later: ["stagger"],
  },
  "eval-result": { motion: ["status"] },
  "run-finish": { motion: ["drawer"] },
  "run-error": { motion: ["status"] },
} as const satisfies Readonly<Record<AgentEventType, Cost>>;

const WIRES: Readonly<Record<Layout, readonly Wire[]>> = {
  desktop: ["guard", "context", "tool", "answer"],
  tablet: ["guard", "tool", "answer"],
  phone: [],
};

// One wire per context card.
const CONTEXT_WIRES = CONTEXT_CARD_IDS.length;

// The costs of the first and of later events of a type in one run, and the hold.
export type CostTable = Readonly<
  Record<AgentEventType, { first: number; later: number; hold: number }>
>;

function sum(durations: readonly Duration[]): number {
  return durations.reduce((total, name) => total + tokens.duration[name], 0);
}

function costOf(cost: Cost, layout: Layout): number {
  const { ticket } = cost;
  if (ticket === undefined) return sum(cost.motion);
  const travels = WIRES[layout].includes(ticket.wire)
    ? tokens.duration[ticket.duration] +
      (ticket.perExtraContextWire === undefined
        ? 0
        : (CONTEXT_WIRES - 1) * tokens.duration[ticket.perExtraContextWire])
    : tokens.duration.hold;
  return sum(cost.motion) + travels;
}

function holdOf(type: string): number {
  return (HOLDS as Readonly<Record<string, number>>)[type] ?? 0;
}

// Chosen once, when a run starts. Under reduced motion every cost and hold is 0, so a run takes its
// recorded time with long gaps cut.
export function costTable(options: Pacing): CostTable {
  const entries = Object.entries(COSTS).map(([type, cost]: [string, Cost]) => {
    if (options.reducedMotion) return [type, { first: 0, later: 0, hold: 0 }];
    const first = costOf(cost, options.layout);
    return [
      type,
      { first, later: cost.later === undefined ? first : sum(cost.later), hold: holdOf(type) },
    ];
  });
  return Object.fromEntries(entries) as CostTable;
}

export const ZERO_COSTS: CostTable = costTable({ layout: "desktop", reducedMotion: true });

// The least time a gate check, a context assembly or a tool call is shown.
export const MIN_SPAN_MS = 520;

// The display time of each event in order, and the wait before it at normal speed:
//
//   max(cost of the previous event, min(recorded gap, gapCapMs), hold of the previous event,
//       what is left of MIN_SPAN_MS when this event ends a short span)
export type Schedule = {
  readonly next: (event: AgentEvent) => { readonly ms: number; readonly waitMs: number };
  readonly reset: () => void;
};

export function createSchedule(
  options: { readonly costs?: CostTable; readonly gapCapMs?: number } = {},
): Schedule {
  const costs = options.costs ?? costTable({ layout: "desktop", reducedMotion: false });
  const gapCapMs = options.gapCapMs ?? GAP_CAP_MS;
  let previous: { atMs: number; ms: number; cost: number; hold: number } | null = null;
  const seen = new Set<AgentEventType>();
  let start: number | null = null;
  let gate: number | null = null;
  let ready = false;
  const calls = new Map<string, number>();
  const closed = new Set<string>();

  // The earliest display time for an event that ends a short span, or null for any other event.
  const spanEnd = (event: AgentEvent): number | null => {
    switch (event.type) {
      case "gate-result":
        return gate === null && start !== null ? start + MIN_SPAN_MS : null;
      case "context-ready":
        return !ready && gate !== null ? gate + MIN_SPAN_MS : null;
      case "tool-result":
      case "tool-error":
      case "approval-request": {
        const call = calls.get(event.callId);
        return call === undefined || closed.has(event.callId) ? null : call + MIN_SPAN_MS;
      }
      default:
        return null;
    }
  };

  return {
    next: (event) => {
      // The cost belongs to this event but is paid before the next one: it is the animation this
      // event starts. An event the reducer will drop still pays it.
      const entry = costs[event.type];
      const cost = seen.has(event.type) ? entry.later : entry.first;
      seen.add(event.type);
      const last = previous;
      let waitMs = 0;
      if (last !== null) {
        const recorded = Math.max(0, Math.min(event.atMs - last.atMs, gapCapMs));
        const end = spanEnd(event);
        const span = end === null ? 0 : end - last.ms;
        waitMs = Math.max(last.cost, recorded, last.hold, span);
      }
      const ms = (last?.ms ?? 0) + waitMs;
      switch (event.type) {
        case "run-start":
          if (start === null) start = ms;
          break;
        case "gate-result":
          if (gate === null) gate = ms;
          break;
        case "context-ready":
          ready = true;
          break;
        case "tool-call":
          if (!calls.has(event.callId)) calls.set(event.callId, ms);
          break;
        case "tool-result":
        case "tool-error":
        case "approval-request":
          if (calls.has(event.callId)) closed.add(event.callId);
          break;
        default:
          break;
      }
      previous = { atMs: event.atMs, ms, cost, hold: entry.hold };
      return { ms, waitMs };
    },
    reset: () => {
      previous = null;
      seen.clear();
      start = null;
      gate = null;
      ready = false;
      calls.clear();
      closed.clear();
    },
  };
}

// One wait between two events: their display times, their measured `atMs` and the real milliseconds
// the wait takes.
export type Release = {
  readonly fromMs: number;
  readonly toMs: number;
  readonly fromAtMs: number;
  readonly toAtMs: number;
  readonly waitMs: number;
};

export type PacerOptions = {
  readonly costs?: CostTable;
  readonly gapCapMs?: number;
  // Scales the waits, never the trace: 2 plays twice as fast.
  readonly speed?: number;
  // Told of every wait before it starts, once the event before it has been applied. The first event
  // has no wait.
  readonly onSchedule?: (release: Release) => void;
};

export type Pacer = {
  // The real milliseconds to wait before applying this event.
  readonly next: (event: AgentEvent) => number;
  // The display time of the event last passed to `next`.
  readonly shown: () => number;
  // Stops waiting: every later event of this run is due at once. Display times stay the same.
  readonly skip: () => void;
  readonly reset: () => void;
};

export function createPacer(options: PacerOptions = {}): Pacer {
  const costs = options.costs ?? costTable({ layout: "desktop", reducedMotion: false });
  const gapCapMs = options.gapCapMs ?? GAP_CAP_MS;
  const speed = options.speed ?? 1;
  if (!(speed > 0) || !Number.isFinite(speed)) {
    throw new RangeError(`createPacer: speed must be a positive number, got ${String(speed)}`);
  }
  if (!(gapCapMs >= 0)) {
    throw new RangeError(`createPacer: gapCapMs must not be negative, got ${String(gapCapMs)}`);
  }

  const schedule = createSchedule({ costs, gapCapMs });
  let previous: { atMs: number; ms: number } | null = null;
  let shown = 0;
  let skipped = false;

  return {
    next: (event: AgentEvent): number => {
      const { ms, waitMs } = schedule.next(event);
      const last = previous;
      previous = { atMs: event.atMs, ms };
      shown = ms;
      if (last === null || skipped) return 0;
      const wait = waitMs / speed;
      options.onSchedule?.({
        fromMs: last.ms,
        toMs: ms,
        fromAtMs: last.atMs,
        toAtMs: event.atMs,
        waitMs: wait,
      });
      return wait;
    },
    shown: () => shown,
    skip: () => {
      skipped = true;
    },
    reset: (): void => {
      previous = null;
      shown = 0;
      skipped = false;
      schedule.reset();
    },
  };
}

// Never waits, so a test state is reached at once and renders the same every time. It still tracks
// display time.
export function createInstantPacer(): Pacer {
  const schedule = createSchedule();
  let shown = 0;
  return {
    next: (event) => {
      shown = schedule.next(event).ms;
      return 0;
    },
    shown: () => shown,
    skip: () => {},
    reset: () => {
      shown = 0;
      schedule.reset();
    },
  };
}

export type Pacing = { readonly layout: Layout; readonly reducedMotion: boolean };

// Used when no run has chosen a pacing: on the server and in the test states.
export const DEFAULT_PACING: Pacing = { layout: "desktop", reducedMotion: false };

// The breakpoints match the stylesheets'.
export function viewportPacing(): Pacing {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return { layout: "desktop", reducedMotion: false };
  }
  const matches = (query: string): boolean => window.matchMedia(query).matches;
  const layout: Layout = matches("(max-width: 767px)")
    ? "phone"
    : matches("(max-width: 1023px)")
      ? "tablet"
      : "desktop";
  return { layout, reducedMotion: matches("(prefers-reduced-motion: reduce)") };
}
