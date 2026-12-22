import type {
  AgentEvent,
  ApprovalStatus,
  CallStatus,
  ContactDraft,
  EvalCheck,
  FinishReason,
  GateCheck,
  RunStatus,
  RunUsage,
  StepUsage,
  ToolName,
  Verdict,
} from "@/lib/schema";

export type StepState = {
  readonly step: number;
  readonly startMs: number;
  readonly finishMs: number | null;
  readonly finishReason: FinishReason | null;
  readonly usage: StepUsage | null;
};

export type CallState = {
  readonly callId: string;
  readonly tool: ToolName;
  // Null for an MCP call, which has no model and so no step.
  readonly step: number | null;
  readonly seq: number;
  readonly input: unknown;
  readonly status: CallStatus;
  // Times recorded in the events, never a clock read.
  readonly startMs: number;
  readonly endMs: number | null;
  readonly durationMs: number | null;
  readonly summary: string | null;
  readonly itemCount: number | null;
  readonly sourceIds: readonly string[];
  readonly message: string | null;
};

export type RunState = {
  readonly runId: string | null;
  // For the REPLAY badge only. Nothing else may depend on whether a run is live.
  readonly mode: "replay" | "live" | null;
  readonly source: "web" | "mcp" | null;
  readonly prompt: string | null;
  readonly queryId: string | null;
  readonly status: RunStatus;
  readonly gate: {
    readonly verdict: "pass" | "refuse";
    readonly checks: readonly GateCheck[];
    readonly atMs: number;
  } | null;
  readonly context: {
    readonly promptChars: number;
    readonly toolCount: number;
    readonly atMs: number;
  } | null;
  readonly steps: readonly StepState[];
  readonly calls: Readonly<Record<string, CallState>>;
  readonly callOrder: readonly string[];
  readonly approval: {
    readonly callId: string;
    readonly draft: ContactDraft;
    readonly state: ApprovalStatus;
  } | null;
  readonly eval: { readonly checks: readonly EvalCheck[]; readonly verdict: Verdict } | null;
  readonly usage: RunUsage | null;
  readonly totalMs: number | null;
  readonly finishedAtMs: number | null;
  readonly errorMessage: string | null;
  // Events the reducer could not place, shown in the Trace tab so a malformed run is visible.
  readonly dropped: number;
  // Every accepted event in order. Never `text-delta` or `block`.
  readonly events: readonly AgentEvent[];
};

const NO_STEPS: readonly StepState[] = [];
const NO_CALL_IDS: readonly string[] = [];
const NO_EVENTS: readonly AgentEvent[] = [];

export function initialState(): RunState {
  return {
    runId: null,
    mode: null,
    source: null,
    prompt: null,
    queryId: null,
    status: "idle",
    gate: null,
    context: null,
    steps: NO_STEPS,
    calls: {},
    callOrder: NO_CALL_IDS,
    approval: null,
    eval: null,
    usage: null,
    totalMs: null,
    finishedAtMs: null,
    errorMessage: null,
    dropped: 0,
    events: NO_EVENTS,
  };
}

export function lastStep(state: RunState): StepState | null {
  return state.steps.at(-1) ?? null;
}

export function callsInOrder(state: RunState): readonly CallState[] {
  const calls: CallState[] = [];
  for (const callId of state.callOrder) {
    const call = state.calls[callId];
    if (call !== undefined) calls.push(call);
  }
  return calls;
}

// A run that awaits approval has ended too: only the visitor's answer is still to come.
export function hasEnded(state: RunState): boolean {
  return (
    state.status === "finished" || state.status === "awaiting-approval" || state.status === "error"
  );
}
