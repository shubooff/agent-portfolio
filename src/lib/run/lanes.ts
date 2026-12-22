import type { AgentEvent, AgentEventType, ToolCallEvent } from "@/lib/schema";
import { DEFAULT_PACING, type Pacing } from "@/lib/replay/pacer";
import { displayTimes } from "./display";

// The run timeline's rows, built from the events alone. Bars are placed on display time (see
// `display.ts`). Every number printed is measured time, from the events' own `atMs`.

export type SegmentKind = "gate" | "context" | "plan" | "read" | "compose" | "tool" | "hitl";
export type RowKey = "gate" | "context" | "agent" | `tools-${number}`;

export type Segment = {
  readonly kind: SegmentKind;
  // Display time, where the bar is drawn. A null end means the bar is still open.
  readonly startMs: number;
  readonly endMs: number | null;
  // Measured time, from the events' `atMs`.
  readonly startAtMs: number;
  readonly endAtMs: number | null;
  readonly startSeq: number;
  readonly endSeq: number | null;
  readonly label: string;
  readonly callId: string | null;
  // Set by a tool-error. A bar left open when the run ended is marked by its null end instead.
  readonly error: boolean;
};

export type Row = {
  readonly key: RowKey;
  readonly label: string;
  readonly segments: readonly Segment[];
};

// Unique within its row. It does not use the start, because two bars may start at the same
// millisecond, or the kind, because an agent bar's kind can change and a new key would remount it.
export function segmentId(segment: Segment, index: number): string {
  return segment.callId === null ? `seg:${index}` : `call:${segment.callId}`;
}

export type Tick = {
  // Display time.
  readonly ms: number;
  // Measured time.
  readonly atMs: number;
  readonly type: AgentEventType;
  readonly seq: number;
};

export type Timeline = {
  readonly rows: readonly Row[];
  readonly ticks: readonly Tick[];
  // The last event's time, on the display clock and as measured.
  readonly nowMs: number;
  readonly nowAtMs: number;
  // The right end of the axis, in display time.
  readonly axisMs: number;
  readonly live: boolean;
  readonly calls: number;
  // The total `run-finish` carries. Null before it and after a `run-error`.
  readonly totalMs: number | null;
};

// While a run plays, the axis ends a little past the shown time, so the run zooms out as it goes.
// Once the run ends, the axis fits its total.
const LIVE_AXIS_MIN_MS = 1500;
const LIVE_AXIS_HEADROOM = 1.12;
const DONE_AXIS_MIN_MS = 1000;

export function liveAxisMs(nowMs: number): number {
  return Math.max(LIVE_AXIS_MIN_MS, nowMs * LIVE_AXIS_HEADROOM);
}

export function doneAxisMs(totalMs: number): number {
  return Math.max(DONE_AXIS_MIN_MS, totalMs);
}

function isTerminal(event: AgentEvent): boolean {
  return event.type === "run-finish" || event.type === "run-error";
}

// The contact run's approval and send come after the run's end, so the timeline leaves them out.
function runEvents(events: readonly AgentEvent[]): readonly AgentEvent[] {
  const end = events.findIndex(isTerminal);
  return end === -1 ? events : events.slice(0, end + 1);
}

type Placed = { readonly event: AgentEvent; readonly ms: number };

type Mark = { readonly ms: number; readonly atMs: number; readonly seq: number };

function markOf(placed: Placed): Mark {
  return { ms: placed.ms, atMs: placed.event.atMs, seq: placed.event.seq };
}

function mark(placed: Placed | undefined): Mark | null {
  return placed === undefined ? null : markOf(placed);
}

function segment(
  kind: SegmentKind,
  label: string,
  start: Mark,
  end: Mark | null,
  extra: { readonly callId?: string; readonly error?: boolean } = {},
): Segment {
  return {
    kind,
    startMs: start.ms,
    endMs: end?.ms ?? null,
    startAtMs: start.atMs,
    endAtMs: end?.atMs ?? null,
    startSeq: start.seq,
    endSeq: end?.seq ?? null,
    label,
    callId: extra.callId ?? null,
    error: extra.error ?? false,
  };
}

function first(placed: readonly Placed[], type: AgentEventType): Placed | undefined {
  return placed.find((one) => one.event.type === type);
}

function gateRow(placed: readonly Placed[]): Row | null {
  const start = first(placed, "run-start");
  if (start?.event.type !== "run-start" || start.event.source !== "web") return null;
  const gate = first(placed, "gate-result");
  const label = gate?.event.type === "gate-result" ? gate.event.verdict : "gate";
  return {
    key: "gate",
    label: "gate",
    segments: [segment("gate", label, markOf(start), mark(gate))],
  };
}

function contextRow(placed: readonly Placed[]): Row | null {
  const gate = first(placed, "gate-result");
  if (gate?.event.type !== "gate-result" || gate.event.verdict !== "pass") return null;
  const ready = mark(first(placed, "context-ready"));
  return {
    key: "context",
    label: "context",
    segments: [segment("context", "context", markOf(gate), ready)],
  };
}

type StepSpan = {
  readonly step: number;
  readonly start: Mark;
  readonly finish: Mark | null;
  readonly finishReason: string | null;
  readonly firstCall: Mark | null;
  // The step's first `text-delta`. Null when the answer's events were not merged in.
  readonly firstText: Mark | null;
};

function stepSpans(placed: readonly Placed[]): readonly StepSpan[] {
  const spans: StepSpan[] = [];
  for (const one of placed) {
    const { event } = one;
    if (event.type === "step-start") {
      spans.push({
        step: event.step,
        start: markOf(one),
        finish: null,
        finishReason: null,
        firstCall: null,
        firstText: null,
      });
      continue;
    }
    const index = spans.length - 1;
    const span = spans[index];
    if (span === undefined) continue;
    if (event.type === "tool-call" && event.step === span.step && span.firstCall === null) {
      spans[index] = { ...span, firstCall: markOf(one) };
    } else if (event.type === "text-delta" && span.finish === null && span.firstText === null) {
      spans[index] = { ...span, firstText: markOf(one) };
    } else if (event.type === "step-finish" && event.step === span.step) {
      spans[index] = { ...span, finish: markOf(one), finishReason: event.finishReason };
    }
  }
  return spans;
}

// The agent's bars, one after another:
// - `plan`, from `context-ready` to step 1's first call, or to its finish when it calls nothing.
// - One bar per later step, from the previous step's finish. It is `read` until the step writes, or
//   finishes without a call. Then it is `compose`, even if the step goes on to call a tool.
// - While the run is live, an open `read` after a step that ended on `tool-calls`. The next step's
//   bar starts at the same time, so it takes over without a jump.
function agentRow(placed: readonly Placed[], live: boolean): Row | null {
  const spans = stepSpans(placed);
  const ready = mark(first(placed, "context-ready"));
  const segments: Segment[] = [];
  if (spans.length === 0 && ready !== null) segments.push(segment("plan", "plan", ready, null));
  spans.forEach((span, index) => {
    if (index === 0) {
      const from = ready !== null && ready.seq < span.start.seq ? ready : span.start;
      segments.push(segment("plan", "plan", from, span.firstCall ?? span.finish));
      return;
    }
    const start = spans[index - 1]?.finish ?? span.start;
    const wroteFirst =
      span.firstText !== null &&
      (span.firstCall === null || span.firstText.seq < span.firstCall.seq);
    if (wroteFirst) segments.push(segment("compose", "compose", start, span.finish));
    else if (span.firstCall !== null) segments.push(segment("read", "read", start, span.firstCall));
    else if (span.finish !== null) segments.push(segment("compose", "compose", start, span.finish));
    else segments.push(segment("read", "read", start, null));
  });
  const last = spans.at(-1);
  if (live && last !== undefined && last.finish !== null && last.finishReason === "tool-calls") {
    segments.push(segment("read", "read", last.finish, null));
  }
  return segments.length === 0 ? null : { key: "agent", label: "agent", segments };
}

function toolRows(placed: readonly Placed[]): readonly Row[] {
  const lanes: Segment[][] = [];
  const calls = placed.filter(
    (one): one is { readonly event: ToolCallEvent; readonly ms: number } =>
      one.event.type === "tool-call",
  );
  calls.forEach((call, index) => {
    const start = markOf(call);
    const hitl = call.event.tool === "draft_contact";
    // A draft's bar ends at its approval request: the visitor's time to decide is not run time.
    const end = placed.find(
      ({ event }) =>
        (event.type === "tool-result" ||
          event.type === "tool-error" ||
          (hitl && event.type === "approval-request")) &&
        event.callId === call.event.callId,
    );
    const bar = segment(
      hitl ? "hitl" : "tool",
      `#${index + 1} ${call.event.tool}`,
      start,
      mark(end),
      {
        callId: call.event.callId,
        error: end?.event.type === "tool-error",
      },
    );
    // A call takes the first row whose last bar has ended, by `seq` as well as by time, so it keeps
    // its row as the run plays on.
    const free = lanes.find((lane) => {
      const prior = lane.at(-1);
      return (
        prior !== undefined &&
        prior.endMs !== null &&
        prior.endSeq !== null &&
        prior.endSeq < start.seq &&
        prior.endMs <= start.ms
      );
    });
    if (free === undefined) lanes.push([bar]);
    else free.push(bar);
  });
  return lanes.map((segments, index) => ({
    key: `tools-${index + 1}` as const,
    label: index === 0 ? "tools" : "",
    segments,
  }));
}

// Pass the pacing the run was played with, so the bars match the playback.
export function lanes(all: readonly AgentEvent[], pacing: Pacing = DEFAULT_PACING): Timeline {
  const events = runEvents(all);
  const times = displayTimes(events, pacing);
  const placed: readonly Placed[] = events.map((event, index) => ({
    event,
    ms: times[index] ?? event.atMs,
  }));
  const finish = events.find((event) => event.type === "run-finish");
  const live = events.length > 0 && !events.some(isTerminal);
  const lastPlaced = placed.at(-1);
  const nowMs = lastPlaced?.ms ?? 0;
  const nowAtMs = lastPlaced?.event.atMs ?? 0;
  const totalMs = finish?.type === "run-finish" ? finish.totalMs : null;
  // The measured total, moved as far as the last event was.
  const displayTotal = totalMs === null ? nowMs : totalMs + (nowMs - nowAtMs);
  const axisMs = live ? liveAxisMs(nowMs) : doneAxisMs(displayTotal);

  const rows: Row[] = [];
  const gate = gateRow(placed);
  if (gate !== null) rows.push(gate);
  const context = contextRow(placed);
  if (context !== null) rows.push(context);
  const agent = agentRow(placed, live);
  if (agent !== null) rows.push(agent);
  rows.push(...toolRows(placed));

  return {
    rows,
    ticks: placed.map(({ event, ms }) => ({
      ms,
      atMs: event.atMs,
      type: event.type,
      seq: event.seq,
    })),
    nowMs,
    nowAtMs,
    axisMs,
    live,
    calls: events.filter((event) => event.type === "tool-call").length,
    totalMs,
  };
}

// Merges the run's events with the answer's, which are kept in a separate store.
export function bySeq(
  run: readonly AgentEvent[],
  answer: readonly AgentEvent[],
): readonly AgentEvent[] {
  if (answer.length === 0) return run;
  return [...run, ...answer].sort((a, b) => a.seq - b.seq);
}
