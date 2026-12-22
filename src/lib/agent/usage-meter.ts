// Counts what a live run is charged against the daily budget: the output tokens its finished steps
// reported, plus one step's maximum when the run stopped with a step possibly still running. A step
// that reported no usage counts as its maximum.

import type { AdapterStreamPart } from "./live-adapter";

export type UsageMeter = {
  readonly observe: (part: AdapterStreamPart) => void;
  /** Output tokens to charge for what has been seen so far. */
  readonly spent: () => number;
};

function stepTokens(tokens: number | undefined, stepMax: number): number {
  return tokens === undefined || !Number.isFinite(tokens) || tokens < 0
    ? stepMax
    : Math.ceil(tokens);
}

export function createUsageMeter(maxOutputTokensPerStep: number): UsageMeter {
  let finished = 0;
  let stepOpen = false;
  let ended = false;
  return {
    observe: (part) => {
      if (part.type === "start-step") {
        stepOpen = true;
      } else if (part.type === "finish-step") {
        stepOpen = false;
        finished += stepTokens(part.usage.outputTokens, maxOutputTokensPerStep);
      } else if (part.type === "finish") {
        ended = true;
      }
    },
    // Without `finish`, a step may be running before its `start-step` arrives, because the next
    // model call goes out as soon as the last tool returns.
    spent: () => finished + (stepOpen || !ended ? maxOutputTokensPerStep : 0),
  };
}
