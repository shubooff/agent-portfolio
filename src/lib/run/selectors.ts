import type {
  AgentConfig,
  AnswerCard,
  ApprovalStatus,
  ContactDraft,
  ContextCardId,
  ContextCardStatus,
  EvalCheck,
  FinishReason,
  GateCheck,
  GateStatus,
  LoopStep,
  LoopStepStatus,
  RunLabelStatus,
  ToolCardStatus,
  ToolName,
} from "@/lib/schema";
import {
  type AnswerState,
  answerLine,
  answerOf,
  emptyAnswer,
  stepText,
  withoutCitations,
} from "./answer";
import { isCommandText } from "@/lib/ui/ask";
import { type CallState, callsInOrder, hasEnded, lastStep, type RunState } from "./state";

// Pure functions that turn run state into what the page shows. Every number and label comes from an
// event or the config. Nothing is timed or estimated.

// The part of the config the selectors read.
export type RunConfig = Pick<AgentConfig, "model" | "tools" | "contextCards">;

const NO_CHECKS: readonly GateCheck[] = [];

export function formatMs(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function anyCall(state: RunState, test: (call: CallState) => boolean): boolean {
  return Object.values(state.calls).some(test);
}

function stepHasCall(state: RunState, step: number): boolean {
  return anyCall(state, (call) => call.step === step);
}

export function loopPhase(state: RunState): LoopStep | null {
  if (state.status === "idle" || hasEnded(state)) return null;
  if (anyCall(state, (call) => call.status === "open")) return "call";
  const last = lastStep(state);
  // The gate and context moments, a refused gate, and an MCP run outside its one call.
  if (last === null) return null;
  if (last.finishMs !== null) return last.finishReason === "tool-calls" ? "read" : "answer";
  if (!stepHasCall(state, last.step)) return last.step === 1 ? "plan" : "answer";
  return "call";
}

// The phases this run has reached. A step that goes on to call a tool has answered nothing, so
// Answer needs a step that finished for another reason.
function reached(state: RunState): Record<LoopStep, boolean> {
  const finished = (step: RunState["steps"][number]): boolean => step.finishMs !== null;
  return {
    plan: state.steps.length > 0,
    call: state.callOrder.length > 0,
    read: state.steps.some((step) => finished(step) && step.finishReason === "tool-calls"),
    answer: state.steps.some((step) => finished(step) && step.finishReason !== "tool-calls"),
  };
}

export function loopSteps(state: RunState): Record<LoopStep, LoopStepStatus> {
  const phase = loopPhase(state);
  const seen = reached(state);
  const status = (step: LoopStep): LoopStepStatus =>
    step === phase ? "active" : seen[step] ? "done" : "idle";
  return {
    plan: status("plan"),
    call: status("call"),
    read: status("read"),
    answer: status("answer"),
  };
}

export function stepCounter(state: RunState): string {
  if (state.source === "mcp") return "mcp call";
  if (state.usage !== null) return plural(state.usage.steps, "step", "steps");
  const last = lastStep(state);
  return last === null ? "idle" : `step ${last.step}`;
}

export function meter(state: RunState): string {
  if (state.totalMs === null) return "";
  return `${plural(state.callOrder.length, "call", "calls")} · ${formatMs(state.totalMs)}`;
}

// The idle sentence before any run, the message after an error, and while a run plays the text the
// model wrote in the current step.
export function thinkLine(
  state: RunState,
  idle: string,
  answer: AnswerState = emptyAnswer(),
): string {
  if (state.status === "idle") return idle;
  if (state.status === "error") return state.errorMessage ?? "";
  if (state.status !== "running") return "";
  const text = stepText(answer, state.runId, lastStep(state)?.step ?? null);
  return withoutCitations(text, citedIds(state, answer));
}

export type GateCard = {
  readonly s: GateStatus;
  readonly verdict: string;
  // The verdict without its detail, shown where the row is too short for the whole.
  readonly short: string;
  readonly checks: readonly GateCheck[];
};

// The short form is always a prefix of the verdict.
function verdictOf(short: string, detail: string | null): { verdict: string; short: string } {
  return { verdict: detail === null ? short : `${short} · ${detail}`, short };
}

function whole(verdict: string): { verdict: string; short: string } {
  return { verdict, short: verdict };
}

// The ask box's text shows only while no run is in progress. `askUnknown` means the typed command
// matched none, or several.
export function gateCard(state: RunState, askText = "", askUnknown = false): GateCard {
  const inProgress = state.status === "running" || state.status === "awaiting-approval";
  if (!inProgress && askUnknown) {
    return { s: "listen", ...verdictOf("unknown", "try /help"), checks: NO_CHECKS };
  }
  if (!inProgress && askText.length > 0) {
    return {
      s: "listen",
      ...whole(isCommandText(askText) ? "command" : `${askText.length} chars`),
      checks: NO_CHECKS,
    };
  }
  if (state.source === "mcp")
    return { s: "quiet", ...verdictOf("not used", "mcp"), checks: NO_CHECKS };
  const gate = state.gate;
  if (gate === null) {
    return state.status === "running"
      ? { s: "active", ...whole("screening"), checks: NO_CHECKS }
      : { s: "idle", ...whole("armed"), checks: NO_CHECKS };
  }
  if (gate.verdict === "pass") {
    return {
      s: "pass",
      ...verdictOf("pass", plural(gate.checks.length, "check", "checks")),
      checks: gate.checks,
    };
  }
  const failing = gate.checks.find((check) => !check.pass);
  return {
    s: "refuse",
    ...verdictOf("refused", failing === undefined ? null : failing.name),
    checks: gate.checks,
  };
}

export type CardView<S extends string> = { readonly s: S; readonly line: string | null };

export function toolCard(
  state: RunState,
  tool: ToolName,
  config: RunConfig,
): CardView<ToolCardStatus> {
  if (config.tools.find((entry) => entry.name === tool)?.status === "later") {
    return { s: "later", line: null };
  }
  const calls = callsInOrder(state).filter((call) => call.tool === tool);
  const has = (status: CallState["status"]): boolean =>
    calls.some((call) => call.status === status);
  if (has("awaiting-approval")) return { s: "awaiting", line: null };
  if (has("sending")) return { s: "sending", line: "sending" };
  // A live call wins over an earlier error, so a retry shows as running.
  if (!hasEnded(state) && has("open")) return { s: "active", line: null };
  // An open call after the run ended never got its result.
  const failed = calls.find(
    (call) => call.status === "error" || (call.status === "open" && hasEnded(state)),
  );
  if (failed !== undefined) return { s: "error", line: failed.message ?? "no result" };
  if (has("denied")) return { s: "denied", line: "denied" };
  if (has("done")) return { s: "done", line: null };
  return { s: state.status === "idle" ? "idle" : "quiet", line: null };
}

function contextBase(state: RunState): ContextCardStatus {
  if (state.source === "mcp") return "quiet";
  if (state.gate === null || state.gate.verdict === "refuse") return "idle";
  if (state.context !== null) return "done";
  // A run that ended between the gate and `context-ready` assembled nothing.
  return state.status === "running" ? "active" : "idle";
}

function cachedTokens(state: RunState): number {
  let total = 0;
  for (const step of state.steps) {
    const cached = step.usage?.cachedInputTokens;
    if (typeof cached === "number") total += cached;
  }
  return total;
}

export function contextCard(
  state: RunState,
  key: ContextCardId,
  config: RunConfig,
): CardView<ContextCardStatus> {
  const caption = config.contextCards.find((card) => card.id === key)?.caption ?? null;
  const base = contextBase(state);
  const finished = state.totalMs !== null;
  const assembled = base !== "quiet" && base !== "idle";
  const context = state.context;

  switch (key) {
    case "question":
      return {
        s: base,
        line:
          context === null
            ? caption
            : `${context.promptChars} / ${config.model.maxPromptChars} chars · no history`,
      };
    case "profile": {
      // The provider reports cached input only at a step's end.
      const cached = cachedTokens(state);
      return {
        s: base,
        line: cached > 0 ? `cache hit · ${cached.toLocaleString("en-US")} tokens` : caption,
      };
    }
    case "tools":
      return {
        s: assembled && loopPhase(state) === "plan" ? "active" : base,
        line:
          context === null
            ? caption
            : `${plural(context.toolCount, "tool", "tools")} · JSON schemas`,
      };
    case "limits": {
      const last = lastStep(state);
      const open = last !== null && last.finishMs === null && state.status === "running";
      return {
        s: !assembled ? base : open ? "active" : finished ? "done" : base,
        line:
          context === null
            ? caption
            : `step ${last?.step ?? 0} / ${config.model.maxSteps} · ${config.model.maxOutputTokens.toLocaleString("en-US")} tokens out`,
      };
    }
    case "format":
      return {
        s: !assembled ? base : loopPhase(state) === "answer" ? "active" : finished ? "done" : base,
        line: caption,
      };
    default:
      return { s: base, line: caption };
  }
}

export type RunLabel = { readonly s: RunLabelStatus; readonly text: string };

// The run's finish reason as far as the events have said it. The AI SDK starts no step after one
// that ended on anything but `tool-calls`, so a finished last step's reason is the run's.
function finalFinishReason(state: RunState): FinishReason | null {
  if (state.usage !== null) return state.usage.finishReason;
  const last = lastStep(state);
  return last === null || last.finishMs === null ? null : last.finishReason;
}

// Whether the model's provider refused to answer, which the AI SDK reports as `content-filter`.
// True from the refusing step's end, not only after `run-finish`, so the run never reads
// `ungrounded` in between.
export function declinedByModel(state: RunState): boolean {
  return (
    (state.status === "running" || state.status === "finished") &&
    state.source === "web" &&
    state.gate?.verdict === "pass" &&
    state.approval === null &&
    finalFinishReason(state) === "content-filter"
  );
}

// The evaluator's failed `completion` check, which names the finish reason.
function declinedCheck(state: RunState): EvalCheck | null {
  const check = state.eval?.checks.find((one) => one.name === "completion");
  return check === undefined || check.pass ? null : check;
}

export function runStateLabel(state: RunState): RunLabel {
  switch (state.status) {
    case "idle":
      return { s: "idle", text: "ready" };
    case "running":
      return { s: "busy", text: state.source === "mcp" ? "mcp call" : "working" };
    case "awaiting-approval":
      return { s: "busy", text: "awaiting approval" };
    case "error":
      return { s: "error", text: "error" };
    case "finished":
      break;
  }
  if (state.source === "mcp") return { s: "done", text: "returned" };
  if (state.gate?.verdict === "refuse") return { s: "done", text: "refused" };
  if (declinedByModel(state)) return { s: "done", text: "declined" };
  if (state.approval?.state === "denied") return { s: "done", text: "not sent" };
  if (state.approval?.state === "failed") return { s: "error", text: "not sent" };
  if (state.eval?.verdict === "failed") return { s: "error", text: "answered · failed checks" };
  if (state.eval?.verdict === "ungrounded") return { s: "error", text: "answered · ungrounded" };
  return { s: "done", text: "answered" };
}

// Null before any run, when the page shows the config's sentence.
export function drawerStatus(state: RunState): string | null {
  if (state.status === "idle") return null;
  if (state.status === "error") return `error · ${state.errorMessage ?? "no message"}`;
  if (state.source === "mcp") return `mcp · ${plural(state.callOrder.length, "call", "calls")}`;
  if (state.gate?.verdict === "refuse") {
    const failing = state.gate.checks.find((check) => !check.pass);
    return failing === undefined ? "refused" : `refused · ${failing.name}: ${failing.detail}`;
  }
  // The evaluator's verdict for a declined run is `ungrounded`, which would read as a grounding
  // problem, so the status names the refusal instead.
  if (declinedByModel(state)) {
    const check = declinedCheck(state);
    return check === null ? "declined" : `declined · ${check.name}: ${check.detail}`;
  }
  const evaluation = state.eval;
  if (evaluation === null) {
    const last = lastStep(state);
    return last === null ? "working" : `working · step ${last.step}`;
  }
  if (evaluation.verdict === "verified") {
    const sources = plural(sourceCount(state), "source", "sources");
    return `verified · ${sources} · ${plural(state.callOrder.length, "call", "calls")}`;
  }
  if (evaluation.verdict === "ungrounded") {
    const toolUse = evaluation.checks.find((check) => check.name === "tool-use");
    return toolUse === undefined ? "ungrounded" : `ungrounded · ${toolUse.detail}`;
  }
  const failing = evaluation.checks.find((check) => !check.pass);
  return failing === undefined ? "failed" : `failed · ${failing.name}: ${failing.detail}`;
}

export type Counters = {
  readonly calls: number;
  readonly sources: number;
  readonly step: number;
  readonly maxSteps: number;
};

// The distinct content ids the run's completed calls returned, in order.
export function answerSources(state: RunState): readonly string[] {
  const sources = new Set<string>();
  for (const event of state.events) {
    if (event.type !== "tool-result") continue;
    if (state.calls[event.callId]?.status !== "done") continue;
    for (const id of event.sourceIds) sources.add(id);
  }
  return [...sources];
}

// The ids the text may cite: every id a tool returned and every id a card carries.
function citedIds(state: RunState, answer: AnswerState): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const event of state.events) {
    if (event.type === "tool-result") for (const id of event.sourceIds) ids.add(id);
  }
  for (const { card } of answerOf(answer, state.runId).cards) {
    for (const id of card.sourceIds) ids.add(id);
  }
  return ids;
}

function sourceCount(state: RunState): number {
  return answerSources(state).length;
}

export function counters(state: RunState, config: RunConfig): Counters {
  return {
    calls: state.callOrder.length,
    sources: sourceCount(state),
    step: lastStep(state)?.step ?? 0,
    maxSteps: config.model.maxSteps,
  };
}

// The number on a call's ticket and timeline bar, from 1. Null for a call the run never made.
export function callNumber(state: RunState, callId: string): number | null {
  const index = state.callOrder.indexOf(callId);
  return index === -1 ? null : index + 1;
}

// An MCP run makes a single call, so its first is the one to show.
export function mcpCall(state: RunState): CallState | null {
  if (state.source !== "mcp") return null;
  const first = state.callOrder[0];
  return first === undefined ? null : (state.calls[first] ?? null);
}

// The status line in parts, so that one can be coloured. Joined, they are always `drawerStatus`'s
// text.
export type StatusPart = { readonly text: string; readonly tone: "ok" | "bad" | null };

export function drawerStatusParts(state: RunState): readonly StatusPart[] | null {
  const words = drawerStatus(state);
  if (words === null) return null;
  const evaluation = state.eval;
  if (
    state.status !== "error" &&
    state.gate?.verdict !== "refuse" &&
    !declinedByModel(state) &&
    evaluation !== null
  ) {
    if (evaluation.verdict === "verified" && words.startsWith("verified")) {
      return [
        { text: "verified", tone: "ok" },
        { text: words.slice("verified".length), tone: null },
      ];
    }
    const failing = evaluation.checks.find((check) => !check.pass);
    const lead = "failed · ";
    if (evaluation.verdict === "failed" && failing !== undefined && words.startsWith(lead)) {
      return [
        { text: lead, tone: null },
        { text: failing.name, tone: "bad" },
        { text: words.slice(lead.length + failing.name.length), tone: null },
      ];
    }
  }
  return [{ text: words, tone: null }];
}

// Every event of the trace, from the run store and from the answer.
export function traceCount(state: RunState, answer: AnswerState): number {
  return state.events.length + answerOf(answer, state.runId).events.length;
}

export type PaneCard = {
  readonly seq: number;
  readonly card: AnswerCard;
  readonly tool: CallState["tool"] | null;
};

// The run's approval, its state and, once a send has settled, its message.
export type DraftView = {
  readonly runId: string;
  readonly callId: string;
  readonly draft: ContactDraft;
  readonly state: ApprovalStatus;
  readonly message: string | null;
};

export function draftView(state: RunState): DraftView | null {
  const { approval, runId } = state;
  if (approval === null || runId === null) return null;
  const call = state.calls[approval.callId];
  const message =
    approval.state === "sent"
      ? (call?.summary ?? null)
      : approval.state === "failed"
        ? (call?.message ?? null)
        : null;
  return { runId, callId: approval.callId, draft: approval.draft, state: approval.state, message };
}

export type AnswerPaneView =
  | { readonly kind: "welcome" }
  | { readonly kind: "composing" }
  | {
      readonly kind: "refused";
      readonly prompt: string;
      readonly checks: readonly GateCheck[];
    }
  | {
      // The cards returned before the refusal stay. The unfinished text does not.
      readonly kind: "declined";
      readonly prompt: string;
      readonly cards: readonly PaneCard[];
      readonly checks: readonly EvalCheck[];
    }
  | {
      readonly kind: "error";
      readonly prompt: string | null;
      // The cards that arrived before the error. The unfinished text is dropped.
      readonly cards: readonly PaneCard[];
      readonly message: string;
    }
  | {
      readonly kind: "answer";
      readonly prompt: string;
      readonly line: string;
      readonly cards: readonly PaneCard[];
      // Null unless the run asked for approval.
      readonly draft: DraftView | null;
      readonly sources: readonly string[];
      // The query whose follow-ups to show, once the run has finished.
      readonly followUpsOf: string | null;
    };

// A card id is `<callId>-<n>`, and the callId may hold hyphens itself.
function cardTool(state: RunState, card: AnswerCard): CallState["tool"] | null {
  const callId = card.id.slice(0, card.id.lastIndexOf("-"));
  return state.calls[callId]?.tool ?? null;
}

function paneCards(state: RunState, answer: AnswerState): readonly PaneCard[] {
  return answerOf(answer, state.runId).cards.map(({ seq, card }) => ({
    seq,
    card,
    tool: cardTool(state, card),
  }));
}

export function answerPane(state: RunState, answer: AnswerState): AnswerPaneView {
  // A trace that could not be loaded has its own runId, so it shows no cards of the run before it.
  if (state.status === "error") {
    return {
      kind: "error",
      prompt: state.prompt,
      cards: paneCards(state, answer),
      message: state.errorMessage ?? "",
    };
  }
  if (state.status === "idle" || state.runId === null) return { kind: "welcome" };
  const prompt = state.prompt ?? "";
  if (state.gate?.verdict === "refuse") {
    return { kind: "refused", prompt, checks: state.gate.checks.filter((check) => !check.pass) };
  }
  if (declinedByModel(state)) {
    const check = declinedCheck(state);
    return {
      kind: "declined",
      prompt,
      cards: paneCards(state, answer),
      checks: check === null ? [] : [check],
    };
  }
  const own = answerOf(answer, state.runId);
  if (own.cards.length === 0 && !hasEnded(state)) return { kind: "composing" };
  return {
    kind: "answer",
    prompt,
    line: withoutCitations(answerLine(answer, state.runId), citedIds(state, answer)),
    cards: paneCards(state, answer),
    draft: draftView(state),
    sources: answerSources(state),
    followUpsOf: state.status === "finished" ? state.queryId : null,
  };
}
