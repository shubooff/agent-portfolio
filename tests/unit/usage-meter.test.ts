import { describe, expect, it } from "vitest";
import type { AdapterStreamPart } from "../../src/lib/agent/live-adapter";
import { createUsageMeter } from "../../src/lib/agent/usage-meter";

// A run is charged its finished steps' output tokens, plus one step's maximum for a step still
// running when the run ended without `finish`. A step whose usage is unknown counts as its maximum.

const STEP_MAX = 1200;

function usage(outputTokens: number | undefined) {
  return { inputTokens: 100, outputTokens };
}

const startStep: AdapterStreamPart = { type: "start-step" };
const finishStep = (outputTokens: number | undefined): AdapterStreamPart => ({
  type: "finish-step",
  finishReason: "stop",
  usage: usage(outputTokens),
});
const finish = (outputTokens: number | undefined): AdapterStreamPart => ({
  type: "finish",
  finishReason: "stop",
  totalUsage: usage(outputTokens),
});

function spentAfter(parts: readonly AdapterStreamPart[]): number {
  const meter = createUsageMeter(STEP_MAX);
  for (const part of parts) meter.observe(part);
  return meter.spent();
}

describe("createUsageMeter", () => {
  it("charges a finished run the sum of its steps' output tokens", () => {
    expect(spentAfter([startStep, finishStep(20), startStep, finishStep(45), finish(65)])).toBe(65);
  });

  it("charges a run that ended mid-step its finished steps plus one step's maximum", () => {
    expect(spentAfter([startStep, finishStep(20), startStep, { type: "abort" }])).toBe(
      20 + STEP_MAX,
    );
  });

  it("charges one step's maximum when no step finished and no finish came", () => {
    expect(spentAfter([])).toBe(STEP_MAX);
    expect(spentAfter([startStep, { type: "error", error: new Error("x") }])).toBe(STEP_MAX);
  });

  it("charges one step's maximum when the run ended between steps without finish", () => {
    // A step's model call may already be on its way before its `start-step` arrives.
    expect(spentAfter([startStep, finishStep(20)])).toBe(20 + STEP_MAX);
  });

  it("charges a step still open when finish came after an error", () => {
    expect(
      spentAfter([startStep, finishStep(20), startStep, { type: "error", error: 1 }, finish(20)]),
    ).toBe(20 + STEP_MAX);
  });

  it.each([
    ["unknown", undefined, STEP_MAX],
    ["NaN", Number.NaN, STEP_MAX],
    ["negative", -5, STEP_MAX],
    ["infinite", Number.POSITIVE_INFINITY, STEP_MAX],
    ["a fraction", 12.2, 13],
    ["zero", 0, 0],
  ])("counts a step whose output tokens are %s as %s", (_name, tokens, charged) => {
    expect(spentAfter([startStep, finishStep(tokens), finish(tokens)])).toBe(charged);
  });
});
