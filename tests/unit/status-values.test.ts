import { describe, expect, it } from "vitest";
import type * as z from "zod";
import agentConfig from "../sample-site/agent.config";
import { reduce, reduceAll } from "@/lib/run/reducer";
import {
  contextCard,
  gateCard,
  loopPhase,
  loopSteps,
  type RunConfig,
  runStateLabel,
  toolCard,
} from "@/lib/run/selectors";
import { initialState, type RunState } from "@/lib/run/state";
import {
  AgentEventSchema,
  type AgentEvent,
  ApprovalStatusSchema,
  CallStatusSchema,
  ContextCardIdSchema,
  ContextCardStatusSchema,
  GateStatusSchema,
  LoopStepSchema,
  LoopStepStatusSchema,
  RunLabelStatusSchema,
  RunStatusSchema,
  ToolCardStatusSchema,
  ToolNameSchema,
  VerdictSchema,
} from "@/lib/schema";
import {
  contactApproved,
  contactDenied,
  contactRun,
  contactSendFailed,
  fixture,
  FIXTURE_NAMES,
  fitRun,
  indexOf,
} from "./helpers/runs";

// The type checker stops a selector from returning a value its schema lacks. This test catches a
// schema value that nothing produces, and a run-time value the schema refuses.

const config: RunConfig = agentConfig;
// No tool in the config is `later`, but the state is still allowed, so declare one here.
const laterConfig: RunConfig = {
  ...config,
  tools: config.tools.map((tool) =>
    tool.name === "get_lab" ? { ...tool, status: "later", mcp: "later", query: null } : tool,
  ),
};

// Every state of every fixture and contact run, plus the cases no whole run reaches: a run-error
// mid-run, a run-error between a passing gate and context-ready, and a call left open by
// run-finish.
function corpus(): RunState[] {
  const runs: AgentEvent[][] = [
    ...FIXTURE_NAMES.map((name) => [...fixture(name).events]),
    contactRun(),
    contactApproved(),
    contactDenied(),
    contactSendFailed(),
  ];
  const states: RunState[] = [initialState()];
  for (const events of runs) {
    let state = initialState();
    for (const event of events) {
      state = reduce(state, event);
      states.push(state);
    }
  }
  const fit = fitRun();
  const midRun = reduceAll(initialState(), fit.slice(0, indexOf(fit, "step-start") + 1));
  states.push(
    reduce(
      midRun,
      AgentEventSchema.parse({ type: "run-error", seq: 50, atMs: 999, message: "it broke" }),
    ),
  );
  const gatePassed = reduceAll(initialState(), fit.slice(0, indexOf(fit, "gate-result") + 1));
  states.push(
    reduce(
      gatePassed,
      AgentEventSchema.parse({ type: "run-error", seq: 51, atMs: 60, message: "it broke" }),
    ),
  );
  const oneCall = reduceAll(initialState(), fit.slice(0, indexOf(fit, "tool-call") + 1));
  states.push(
    reduce(
      oneCall,
      AgentEventSchema.parse({
        type: "run-finish",
        seq: 40,
        atMs: 500,
        usage: { inputTokens: null, outputTokens: null, steps: 0, finishReason: null },
        totalMs: 500,
      }),
    ),
  );
  return states;
}

// What the gate may be passed: empty, a question being typed, a slash command.
const ASK_TEXTS = ["", "Is he a fit", "/whoami"];

type Produced = Record<
  | "run"
  | "call"
  | "approval"
  | "runLabel"
  | "gate"
  | "loopPhase"
  | "loopStep"
  | "contextCard"
  | "toolCard"
  | "verdict",
  Set<string>
>;

function produced(): Produced {
  const out: Produced = {
    run: new Set(),
    call: new Set(),
    approval: new Set(),
    runLabel: new Set(),
    gate: new Set(),
    loopPhase: new Set(),
    loopStep: new Set(),
    contextCard: new Set(),
    toolCard: new Set(),
    verdict: new Set(),
  };
  for (const state of corpus()) {
    out.run.add(state.status);
    for (const call of Object.values(state.calls)) out.call.add(call.status);
    if (state.approval !== null) out.approval.add(state.approval.state);
    if (state.eval !== null) out.verdict.add(state.eval.verdict);
    out.runLabel.add(runStateLabel(state).s);
    for (const ask of ASK_TEXTS) out.gate.add(gateCard(state, ask).s);
    const phase = loopPhase(state);
    if (phase !== null) out.loopPhase.add(phase);
    for (const status of Object.values(loopSteps(state))) out.loopStep.add(status);
    for (const id of ContextCardIdSchema.options)
      out.contextCard.add(contextCard(state, id, config).s);
    for (const tool of ToolNameSchema.options) {
      out.toolCard.add(toolCard(state, tool, config).s);
      out.toolCard.add(toolCard(state, tool, laterConfig).s);
    }
  }
  return out;
}

const PAIRS: ReadonlyArray<[keyof Produced, z.ZodEnum]> = [
  ["run", RunStatusSchema],
  ["call", CallStatusSchema],
  ["approval", ApprovalStatusSchema],
  ["runLabel", RunLabelStatusSchema],
  ["gate", GateStatusSchema],
  ["loopPhase", LoopStepSchema],
  ["loopStep", LoopStepStatusSchema],
  ["contextCard", ContextCardStatusSchema],
  ["toolCard", ToolCardStatusSchema],
  ["verdict", VerdictSchema],
];

const sorted = (values: Iterable<string>): string[] => [...values].sort();

describe("status values: the schemas and what produces them", () => {
  const seen = produced();

  it.each(PAIRS)(
    "%s: every value produced is in its schema, and every value is produced",
    (key, schema) => {
      for (const value of seen[key]) expect(schema.safeParse(value).success, value).toBe(true);
      expect(sorted(seen[key])).toEqual(sorted(schema.options.map(String)));
    },
  );
});
