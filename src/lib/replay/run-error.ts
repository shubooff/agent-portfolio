import type { RunErrorEvent } from "@/lib/schema";
import { ERROR_MESSAGE_MAX } from "@/lib/schema/limits";

function clip(message: string): string {
  return message.length <= ERROR_MESSAGE_MAX
    ? message
    : `${message.slice(0, ERROR_MESSAGE_MAX - 1)}…`;
}

// A failure is an event, not an exception: a missing or broken trace reaches the board as a
// `run-error`. With a `runId` it is a run of its own, which the reducer takes even after another
// run has ended; without one, only while idle or during a run.
export function runErrorEvent(message: string, runId?: string): RunErrorEvent {
  return {
    type: "run-error",
    seq: 0,
    atMs: 0,
    ...(runId === undefined ? {} : { runId }),
    message: clip(message.trim() === "" ? "the run could not start" : message),
  };
}
