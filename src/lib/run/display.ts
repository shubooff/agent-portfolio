import {
  costTable,
  createSchedule,
  DEFAULT_PACING,
  MIN_SPAN_MS,
  type Pacing,
} from "@/lib/replay/pacer";
import type { AgentEvent } from "@/lib/schema";

// Display time is the timeline's clock: the sum of the pacer's waits before each event. Bars are
// placed on it, so an open bar grows for as long as the playback waits. Every number printed is
// measured time, so bar lengths are not to scale.

export { MIN_SPAN_MS };

// Pass every event the pacer saw, the answer's included, or the times will not match the playback.
export function displayTimes(
  events: readonly AgentEvent[],
  pacing: Pacing = DEFAULT_PACING,
): readonly number[] {
  const schedule = createSchedule({ costs: costTable(pacing) });
  return events.map((event) => schedule.next(event).ms);
}

// The measured time at a display time between two events: linear between them, never outside them.
export function measuredBetween(
  from: { readonly ms: number; readonly atMs: number },
  to: { readonly ms: number; readonly atMs: number },
  ms: number,
): number {
  if (!(to.ms > from.ms)) return to.atMs;
  const progress = Math.min(1, Math.max(0, (ms - from.ms) / (to.ms - from.ms)));
  return from.atMs + (to.atMs - from.atMs) * progress;
}
