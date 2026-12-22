import type { AgentEventType } from "@/lib/schema";
import {
  liveAxisMs,
  type RowKey,
  type Segment,
  segmentId,
  type SegmentKind,
  type Timeline,
} from "./lanes";
import { formatMs } from "./selectors";

// The run timeline as it is drawn: the bars, the ticks and their words. A pure function of
// `lanes()`, so it reads no clock and measures no element. Positions are display time, and printed
// numbers are measured time.

// The signal colour of a tick. An event missing from the map below takes the agent's.
export type TickSignal = "eval" | "context" | "tool" | "hitl" | "agent";

const EVENTS_LABEL = "events";

const TICK_SIGNAL: Readonly<Partial<Record<AgentEventType, TickSignal>>> = {
  "run-start": "eval",
  "gate-result": "eval",
  "context-ready": "context",
  "tool-call": "tool",
  "tool-result": "tool",
  "tool-error": "hitl",
  "approval-request": "hitl",
  "run-error": "hitl",
};

// A bar's words at one length: the label with its time, the label alone, or the label's first word.
export type SegmentText = { readonly fit: "full" | "label" | "short"; readonly text: string };

export type DrawnSegment = {
  // Unique in its row.
  readonly key: string;
  readonly kind: SegmentKind;
  // Display time: where the bar starts and how long it is drawn.
  readonly startMs: number;
  readonly spanMs: number;
  // Longest first. CSS shows the first that fits inside the bar. An open bar has no time.
  readonly texts: readonly SegmentText[];
  // The title and the accessible name.
  readonly name: string;
  // Still open while the run is live.
  readonly open: boolean;
  // Closed by a tool-error, or still open when the run ended.
  readonly error: boolean;
};

export type DrawnRow = {
  readonly key: RowKey;
  readonly label: string;
  readonly segments: readonly DrawnSegment[];
};

export type DrawnTick = {
  readonly seq: number;
  // Display time.
  readonly ms: number;
  readonly signal: TickSignal;
  readonly open: boolean;
  readonly title: string;
};

export type TimelineDrawing = {
  readonly empty: boolean;
  readonly live: boolean;
  readonly meta: string;
  readonly rows: readonly DrawnRow[];
  readonly eventsLabel: string;
  readonly ticks: readonly DrawnTick[];
  // The end of the axis, in display time.
  readonly axisMs: number;
  // The shown display time, where the now line stands.
  readonly nowMs: number;
  // The now line, as a fraction of the track.
  readonly now: number;
};

// The playback clock's reading between two events: display time and measured time.
export type StageTime = { readonly ms: number; readonly atMs: number };

// Moves the open bars, the now line, the axis and the running time to the playback clock. The
// measured time never falls below the last event's, so it never moves back.
export function atStage(timeline: Timeline, stage: StageTime | null): Timeline {
  if (stage === null || !timeline.live || !(stage.ms > timeline.nowMs)) return timeline;
  return {
    ...timeline,
    nowMs: stage.ms,
    nowAtMs: Math.max(timeline.nowAtMs, stage.atMs),
    axisMs: liveAxisMs(stage.ms),
  };
}

function calls(count: number): string {
  return `${count} ${count === 1 ? "call" : "calls"}`;
}

// Null when the label is a single word.
function shortOf(label: string): string | null {
  const word = label.split(" ")[0] ?? "";
  return word.length > 0 && word.length < label.length ? word : null;
}

function drawSegment(segment: Segment, index: number, timeline: Timeline): DrawnSegment {
  const open = segment.endMs === null && timeline.live;
  const unanswered = segment.endMs === null && !timeline.live;
  const endMs = segment.endMs ?? timeline.nowMs;
  const endAtMs = segment.endAtMs ?? timeline.nowAtMs;
  const measured = segment.endAtMs === null ? null : segment.endAtMs - segment.startAtMs;
  const span = `(t ${Math.round(segment.startAtMs)}–${Math.round(endAtMs)} ms)`;
  const said =
    measured === null
      ? open
        ? "open"
        : "no result"
      : `${formatMs(measured)}${segment.error ? " · error" : ""}`;
  const short = shortOf(segment.label);
  const texts: SegmentText[] = [
    ...(measured === null
      ? []
      : [{ fit: "full" as const, text: `${segment.label} · ${formatMs(measured)}` }]),
    { fit: "label", text: segment.label },
    ...(short === null ? [] : [{ fit: "short" as const, text: short }]),
  ];
  return {
    key: segmentId(segment, index),
    kind: segment.kind,
    startMs: segment.startMs,
    spanMs: Math.max(0, endMs - segment.startMs),
    texts,
    name: `${segment.label} · ${said} ${span}`,
    open,
    error: segment.error || unanswered,
  };
}

export function drawTimeline(timeline: Timeline, idle: string): TimelineDrawing {
  const empty = timeline.ticks.length === 0;
  if (empty) {
    // The live axis at 0, so a first run starts on its own axis.
    return {
      empty,
      live: false,
      meta: idle,
      rows: [],
      eventsLabel: EVENTS_LABEL,
      ticks: [],
      axisMs: liveAxisMs(0),
      nowMs: 0,
      now: 0,
    };
  }
  const lastTick = timeline.ticks.length - 1;
  return {
    empty,
    live: timeline.live,
    // The shown time while live, the run's total once done.
    meta: timeline.live
      ? `running · ${formatMs(Math.floor(timeline.nowAtMs))}`
      : `${calls(timeline.calls)} · ${formatMs(timeline.totalMs ?? timeline.nowAtMs)}`,
    rows: timeline.rows.map((row) => ({
      key: row.key,
      label: row.label,
      segments: row.segments.map((segment, index) => drawSegment(segment, index, timeline)),
    })),
    eventsLabel: EVENTS_LABEL,
    ticks: timeline.ticks.map((tick, index) => ({
      seq: tick.seq,
      ms: tick.ms,
      signal: TICK_SIGNAL[tick.type] ?? "agent",
      open: timeline.live && index === lastTick,
      title: `${tick.atMs} ms · ${tick.type}`,
    })),
    axisMs: timeline.axisMs,
    nowMs: timeline.nowMs,
    now: Math.min(1, timeline.nowMs / timeline.axisMs),
  };
}
