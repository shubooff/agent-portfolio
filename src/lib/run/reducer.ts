import type {
  AgentEvent,
  ApprovalRequestEvent,
  ApprovalResponseEvent,
  ContextReadyEvent,
  EvalResultEvent,
  GateResultEvent,
  RunErrorEvent,
  RunFinishEvent,
  RunStartEvent,
  StepFinishEvent,
  StepStartEvent,
  ToolCallEvent,
  ToolErrorEvent,
  ToolResultEvent,
} from "@/lib/schema";
import { type CallState, hasEnded, initialState, lastStep, type RunState } from "./state";

// A "dropped" event is counted and changes nothing else. An "ignored" event returns the same state
// object, so subscribers do not re-render.

function dropped(state: RunState): RunState {
  return { ...state, dropped: state.dropped + 1 };
}

function running(state: RunState): boolean {
  return state.status === "running";
}

function accepted(state: RunState, patch: Partial<RunState>, event: AgentEvent): RunState {
  return { ...state, ...patch, events: [...state.events, event] };
}

// Every other call object is kept, so the other cards do not re-render.
function withCall(state: RunState, call: CallState): Readonly<Record<string, CallState>> {
  return { ...state.calls, [call.callId]: call };
}

// A run-error with another runId is a run of its own: a trace that could not be loaded.
function ownRun(state: RunState, event: RunErrorEvent): boolean {
  return event.runId !== undefined && event.runId !== state.runId;
}

// Once a run has ended, only a new run or the answer to a pending approval is accepted. Anything
// else is a late arrival, which is ignored and not counted.
function acceptedAfterEnd(state: RunState, event: AgentEvent): boolean {
  switch (event.type) {
    case "run-start":
      return true;
    case "run-error":
      return ownRun(state, event);
    case "approval-response":
      return state.calls[event.callId]?.status === "awaiting-approval";
    case "tool-result":
    case "tool-error":
      return state.calls[event.callId]?.status === "sending";
    default:
      return false;
  }
}

function onRunStart(state: RunState, event: RunStartEvent): RunState {
  if (state.runId === event.runId) return state;
  return {
    ...initialState(),
    runId: event.runId,
    mode: event.mode,
    source: event.source,
    prompt: event.prompt,
    queryId: event.queryId,
    status: "running",
    events: [event],
  };
}

function onGateResult(state: RunState, event: GateResultEvent): RunState {
  if (!running(state) || state.source !== "web" || state.gate !== null) return dropped(state);
  // After a refusal the next event is `run-finish`, with zero steps.
  return accepted(
    state,
    { gate: { verdict: event.verdict, checks: event.checks, atMs: event.atMs } },
    event,
  );
}

function onContextReady(state: RunState, event: ContextReadyEvent): RunState {
  if (!running(state) || state.gate?.verdict !== "pass" || state.context !== null) {
    return dropped(state);
  }
  return accepted(
    state,
    { context: { promptChars: event.promptChars, toolCount: event.toolCount, atMs: event.atMs } },
    event,
  );
}

function onStepStart(state: RunState, event: StepStartEvent): RunState {
  // An MCP run has no model and so no steps.
  if (!running(state) || state.source !== "web" || state.context === null) return dropped(state);
  const last = lastStep(state);
  const expected = last === null ? 1 : last.step + 1;
  if (event.step !== expected || (last !== null && last.finishMs === null)) return dropped(state);
  return accepted(
    state,
    {
      steps: [
        ...state.steps,
        { step: event.step, startMs: event.atMs, finishMs: null, finishReason: null, usage: null },
      ],
    },
    event,
  );
}

function onToolCall(state: RunState, event: ToolCallEvent): RunState {
  if (!running(state) || state.calls[event.callId] !== undefined) return dropped(state);
  if (state.source === "web") {
    const last = lastStep(state);
    if (last === null || last.finishMs !== null || event.step !== last.step) return dropped(state);
  } else if (event.step !== null) {
    return dropped(state);
  }
  const call: CallState = {
    callId: event.callId,
    tool: event.tool,
    step: event.step,
    seq: event.seq,
    input: event.input,
    status: "open",
    startMs: event.atMs,
    endMs: null,
    durationMs: null,
    summary: null,
    itemCount: null,
    sourceIds: [],
    message: null,
  };
  return accepted(
    state,
    { calls: withCall(state, call), callOrder: [...state.callOrder, event.callId] },
    event,
  );
}

// A settled send also finishes a run that was waiting for it.
function settleSend(
  state: RunState,
  call: CallState,
  outcome: "sent" | "failed",
): Partial<RunState> {
  if (call.status !== "sending" || state.approval?.callId !== call.callId) return {};
  return {
    approval: { ...state.approval, state: outcome },
    ...(state.status === "awaiting-approval" ? { status: "finished" as const } : {}),
  };
}

function onToolResult(state: RunState, event: ToolResultEvent): RunState {
  const call = state.calls[event.callId];
  if (call === undefined) return dropped(state);
  // A repeated result must not start a second ticket.
  if (call.status === "done" || call.status === "error" || call.status === "denied") return state;
  if (call.tool !== event.tool) return dropped(state);
  if (call.status !== "open" && call.status !== "sending") return dropped(state);
  const next: CallState = {
    ...call,
    status: "done",
    endMs: event.atMs,
    durationMs: event.durationMs,
    summary: event.summary,
    itemCount: event.itemCount,
    sourceIds: event.sourceIds,
  };
  return accepted(
    state,
    { calls: withCall(state, next), ...settleSend(state, call, "sent") },
    event,
  );
}

function onToolError(state: RunState, event: ToolErrorEvent): RunState {
  const call = state.calls[event.callId];
  if (call === undefined) return dropped(state);
  if (call.status === "error" || call.status === "denied") return state;
  if (call.tool !== event.tool) return dropped(state);
  if (call.status !== "open" && call.status !== "sending") return dropped(state);
  // A tool error does not end the run.
  const next: CallState = {
    ...call,
    status: "error",
    endMs: event.atMs,
    durationMs: event.durationMs,
    message: event.message,
  };
  return accepted(
    state,
    { calls: withCall(state, next), ...settleSend(state, call, "failed") },
    event,
  );
}

function onStepFinish(state: RunState, event: StepFinishEvent): RunState {
  const last = lastStep(state);
  if (!running(state) || last === null || last.finishMs !== null || event.step !== last.step) {
    return dropped(state);
  }
  const finished = {
    ...last,
    finishMs: event.atMs,
    finishReason: event.finishReason,
    usage: event.usage,
  };
  return accepted(state, { steps: [...state.steps.slice(0, -1), finished] }, event);
}

function onApprovalRequest(state: RunState, event: ApprovalRequestEvent): RunState {
  const call = state.calls[event.callId];
  if (!running(state) || call?.status !== "open" || call.tool !== "draft_contact") {
    return dropped(state);
  }
  return accepted(
    state,
    {
      calls: withCall(state, { ...call, status: "awaiting-approval" }),
      approval: { callId: call.callId, draft: event.draft, state: "pending" },
    },
    event,
  );
}

function onApprovalResponse(state: RunState, event: ApprovalResponseEvent): RunState {
  const call = state.calls[event.callId];
  const approval = state.approval;
  // The visitor can answer only after `run-finish`. A send that started earlier would let
  // `run-finish` call the run done while the message is still being sent.
  if (
    state.status !== "awaiting-approval" ||
    call?.status !== "awaiting-approval" ||
    approval?.callId !== call.callId
  ) {
    return dropped(state);
  }
  if (event.approved) {
    // The run finishes when the send's result arrives.
    return accepted(
      state,
      {
        calls: withCall(state, { ...call, status: "sending" }),
        approval: { ...approval, state: "sending" },
      },
      event,
    );
  }
  // A denial finishes the run: nothing was sent and nothing failed.
  return accepted(
    state,
    {
      calls: withCall(state, { ...call, status: "denied" }),
      approval: { ...approval, state: "denied" },
      status: "finished",
    },
    event,
  );
}

function onEvalResult(state: RunState, event: EvalResultEvent): RunState {
  if (!running(state) || state.source !== "web" || state.eval !== null) return dropped(state);
  return accepted(state, { eval: { checks: event.checks, verdict: event.verdict } }, event);
}

function onRunFinish(state: RunState, event: RunFinishEvent): RunState {
  if (!running(state)) return dropped(state);
  const awaiting = Object.values(state.calls).some((call) => call.status === "awaiting-approval");
  // A call still open stays open: no result arrived, and its card says so.
  return accepted(
    state,
    {
      status: awaiting ? "awaiting-approval" : "finished",
      usage: event.usage,
      totalMs: event.totalMs,
      finishedAtMs: event.atMs,
    },
    event,
  );
}

function onRunError(state: RunState, event: RunErrorEvent): RunState {
  // A run of its own replaces what the page showed and ends at once, with only its message.
  if (ownRun(state, event)) {
    return {
      ...initialState(),
      runId: event.runId ?? null,
      status: "error",
      errorMessage: event.message,
      finishedAtMs: event.atMs,
      events: [event],
    };
  }
  let calls = state.calls;
  for (const call of Object.values(state.calls)) {
    if (
      call.status === "open" ||
      call.status === "awaiting-approval" ||
      call.status === "sending"
    ) {
      calls = { ...calls, [call.callId]: { ...call, status: "error" } };
    }
  }
  const approval =
    state.approval !== null &&
    (state.approval.state === "pending" || state.approval.state === "sending")
      ? { ...state.approval, state: "failed" as const }
      : state.approval;
  return accepted(
    state,
    {
      status: "error",
      calls,
      approval,
      errorMessage: event.message,
      finishedAtMs: event.atMs,
    },
    event,
  );
}

// Pure and total. Returns the same object whenever an event changes nothing.
export function reduce(state: RunState, event: AgentEvent): RunState {
  // Streaming text and cards never enter the run state.
  if (event.type === "text-delta" || event.type === "block") return state;
  if (hasEnded(state) && !acceptedAfterEnd(state, event)) return state;

  switch (event.type) {
    case "run-start":
      return onRunStart(state, event);
    case "gate-result":
      return onGateResult(state, event);
    case "context-ready":
      return onContextReady(state, event);
    case "step-start":
      return onStepStart(state, event);
    case "tool-call":
      return onToolCall(state, event);
    case "tool-result":
      return onToolResult(state, event);
    case "tool-error":
      return onToolError(state, event);
    case "step-finish":
      return onStepFinish(state, event);
    case "approval-request":
      return onApprovalRequest(state, event);
    case "approval-response":
      return onApprovalResponse(state, event);
    case "eval-result":
      return onEvalResult(state, event);
    case "run-finish":
      return onRunFinish(state, event);
    case "run-error":
      return onRunError(state, event);
  }
}

export function reduceAll(state: RunState, events: readonly AgentEvent[]): RunState {
  return events.reduce(reduce, state);
}
