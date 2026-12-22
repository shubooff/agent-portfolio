import "server-only";
import { createEvaluate } from "@/lib/agent/evaluator";
import { gate } from "@/lib/agent/gate";
import { createRunLedger } from "@/lib/agent/ledger";
import { createEmitter } from "@/lib/agent/live-adapter";
import { draftContact } from "@/lib/agent/tools";
import { contactQuery } from "@/lib/replay/contact-query";
import {
  type AgentConfig,
  type AgentEvent,
  type FeaturedQuery,
  type Trace,
  TraceSchema,
} from "@/lib/schema";

// The contact run, built in code because the message is the visitor's and cannot be recorded. The
// gate, the tool, the evaluator and the emitter are the ones a live run uses. Server only: a client
// module that imported this would ship the content and the config.

// No model chose this input. The message is left for the visitor to write.
const DRAFT_INPUT = { intent: "question" } as const;
const CALL_ID = "c1";

export type ContactSequenceOptions = {
  // The monotonic clock `atMs` is measured on.
  readonly now?: () => number;
  // The day for the trace's `recordedAt`.
  readonly today?: () => Date;
};

export { contactQuery };

export async function contactSequence(
  config: AgentConfig,
  options: ContactSequenceOptions = {},
): Promise<Trace> {
  const query = contactQuery(config);
  const events: AgentEvent[] = [];
  const emitter = createEmitter({
    write: (event) => events.push(event),
    ...(options.now === undefined ? {} : { now: options.now }),
    // A refused event would mean this script is broken: fail the build rather than ship it.
    log: (note) => {
      throw new Error(`contact sequence: ${note}`);
    },
  });
  const { maxPromptChars, maxSteps, maxOutputTokens } = config.model;

  emitter.emit({
    type: "run-start",
    runId: `${query.id}-1`,
    mode: "replay",
    source: "web",
    prompt: query.prompt,
    queryId: query.id,
  });

  // A refused prompt ends the run here, as it does on the live endpoint.
  const screened = gate(query.prompt, { maxPromptChars });
  emitter.emit({ type: "gate-result", verdict: screened.verdict, checks: screened.checks });
  if (screened.verdict === "refuse") {
    emitter.emit({
      type: "run-finish",
      usage: { inputTokens: null, outputTokens: null, steps: 0, finishReason: null },
      totalMs: emitter.atMs(),
    });
    return envelope(config, query, events, options);
  }

  emitter.emit({
    type: "context-ready",
    promptChars: query.prompt.trim().length,
    toolCount: config.tools.filter((tool) => tool.status === "built").length,
  });

  emitter.emit({ type: "step-start", step: 1 });
  emitter.emit({
    type: "tool-call",
    callId: CALL_ID,
    step: 1,
    tool: "draft_contact",
    input: DRAFT_INPUT,
  });
  const ledger = createRunLedger();
  const started = emitter.atMs();
  const output = await draftContact(DRAFT_INPUT, { question: query.prompt.trim() });
  ledger.record(CALL_ID, "draft_contact", DRAFT_INPUT, output, emitter.atMs() - started);
  emitter.emit({
    type: "approval-request",
    callId: CALL_ID,
    tool: "draft_contact",
    draft: output.draft,
  });

  // No model ran, so there is no usage to report.
  emitter.emit({
    type: "step-finish",
    step: 1,
    finishReason: "stop",
    usage: { inputTokens: null, outputTokens: null, cachedInputTokens: null },
  });

  const verdict = createEvaluate({ maxSteps, maxOutputTokens })({
    cards: [],
    text: "",
    ledger: ledger.snapshot(),
    steps: [{ finishReason: "stop", outputTokens: null }],
    final: "stop",
    refused: 0,
  });
  emitter.emit({ type: "eval-result", checks: verdict.checks, verdict: verdict.verdict });

  emitter.emit({
    type: "run-finish",
    usage: { inputTokens: null, outputTokens: null, steps: 1, finishReason: "stop" },
    totalMs: emitter.atMs(),
  });
  return envelope(config, query, events, options);
}

// The envelope names the config's model, though no model ran.
function envelope(
  config: AgentConfig,
  query: FeaturedQuery,
  events: readonly AgentEvent[],
  options: ContactSequenceOptions,
): Trace {
  const today = options.today?.() ?? new Date();
  return TraceSchema.parse({
    queryId: query.id,
    recordedAt: today.toISOString().slice(0, 10),
    model: config.model.id,
    prompt: query.prompt,
    events,
  });
}
