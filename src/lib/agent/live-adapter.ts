import type { TextStreamPart, ToolSet } from "ai";
import {
  AgentEventSchema,
  FinishReasonSchema,
  TOOL_CALL_INPUT_MAX_CHARS,
  ToolNameSchema,
  toolSchemas,
  type AgentEvent,
  type AnswerCard,
  type EvalCheck,
  type FinishReason,
  type ToolName,
  type ToolOutput,
  type Verdict,
} from "@/lib/schema";
import { cardsFor } from "./cards";
import { statusOf } from "./errors";
import type { RunLedger, RunLedgerSnapshot } from "./ledger";
import { logError } from "./log";
import { resultFacts } from "./results";

// Maps one pass over the AI SDK's `result.stream` onto this project's `AgentEvent` union. Only
// types are imported from `ai`, so this module never pulls the SDK into a bundle.

// The parts the adapter reads, with only the fields it reads. Every ignored part falls into the
// last arm, whose `type` comes from the SDK's own union, so a part the SDK drops stops compiling
// here.
type Usage = {
  readonly inputTokens: number | undefined;
  readonly outputTokens: number | undefined;
  readonly inputTokenDetails?: { readonly cacheReadTokens: number | undefined };
};

type ReadPart =
  | { readonly type: "start-step" }
  | {
      readonly type: "tool-call";
      readonly toolCallId: string;
      readonly toolName: string;
      readonly input: unknown;
    }
  | {
      readonly type: "tool-result";
      readonly toolCallId: string;
      readonly toolName: string;
      readonly output: unknown;
      readonly preliminary?: boolean | undefined;
    }
  | { readonly type: "tool-error"; readonly toolCallId: string; readonly toolName: string }
  | { readonly type: "text-delta"; readonly text: string }
  | { readonly type: "finish-step"; readonly finishReason: string; readonly usage: Usage }
  | { readonly type: "finish"; readonly finishReason: string; readonly totalUsage: Usage }
  | { readonly type: "error"; readonly error: unknown }
  | { readonly type: "abort" };

export type AdapterStreamPart =
  | ReadPart
  | { readonly type: Exclude<TextStreamPart<ToolSet>["type"], ReadPart["type"]> };

// `seq` and `atMs` are the emitter's to assign. A plain `Omit` over a union would collapse it, so
// this one is distributive.
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type DraftEvent = DistributiveOmit<AgentEvent, "seq" | "atMs">;

export type Emitter = {
  // The event as written, or null when the run had already ended.
  readonly emit: (event: DraftEvent) => AgentEvent | null;
  // Milliseconds since `run-start` on a monotonic clock.
  readonly atMs: () => number;
  readonly ended: () => boolean;
};

const TERMINAL = new Set<AgentEvent["type"]>(["run-finish", "run-error"]);

// One emitter per run. It numbers and times each event from the first one, parses it before
// writing, and refuses everything after a terminal event.
export function createEmitter(options: {
  readonly write: (event: AgentEvent) => void;
  readonly now?: () => number;
  readonly log?: (note: string) => void;
}): Emitter {
  const now = options.now ?? (() => performance.now());
  const log = options.log ?? ((note: string) => logError("live-adapter", note));
  let seq = 0;
  let startedAt: number | null = null;
  let ended = false;

  const atMs = (): number => {
    if (startedAt === null) startedAt = now();
    return Math.max(0, Math.round(now() - startedAt));
  };

  return {
    emit: (draft) => {
      if (ended) {
        log(`refused a '${draft.type}' event after the run ended`);
        return null;
      }
      const event = AgentEventSchema.parse({ ...draft, seq, atMs: atMs() });
      seq += 1;
      if (TERMINAL.has(event.type)) ended = true;
      options.write(event);
      return event;
    },
    atMs,
    ended: () => ended,
  };
}

/**
 * A message safe to show a visitor. A provider's own text can carry a request id, a key prefix or a
 * fragment of the prompt, so it never reaches the stream.
 */
export function safeErrorMessage(cause: unknown): string {
  const status = statusOf(cause);
  if (status === 429) return "The model is rate-limited right now. Try again in a moment.";
  if (typeof status === "number" && status >= 500) {
    return "The model provider is having trouble. Try again in a moment.";
  }
  if (status === 401) return "The model key is not accepted.";
  return "The live run failed before it finished.";
}

export const STREAM_ENDED_EARLY = "The model stream ended before the run finished.";
export const INPUT_REFUSED = "the input did not match the tool's schema";
// A second draft would replace the first one while a person is reviewing it.
export const ONE_DRAFT = "only one draft per run: the first awaits a person";
const TEXT_MAX = 1000;

// Splits text longer than one event may carry, never inside a surrogate pair, which would render a
// character the model did not write.
export function splitText(text: string, max = TEXT_MAX): string[] {
  const pieces: string[] = [];
  let current = "";
  for (const char of text) {
    if (current.length + char.length > max) {
      pieces.push(current);
      current = "";
    }
    current += char;
  }
  if (current.length > 0) pieces.push(current);
  return pieces;
}

// Tool input is echoed when its JSON fits the cap, and as null otherwise.
export function cappedInput(input: unknown): unknown {
  try {
    const json = JSON.stringify(input);
    return json !== undefined && json.length <= TOOL_CALL_INPUT_MAX_CHARS ? input : null;
  } catch {
    return null;
  }
}

// The SDK can report reasons outside the union, such as `interrupted`; they become `other`.
export function finishReasonOf(raw: string): FinishReason {
  const parsed = FinishReasonSchema.safeParse(raw);
  return parsed.success ? parsed.data : "other";
}

function count(value: number | undefined): number | null {
  return value === undefined ? null : value;
}

function cardsOf<K extends ToolName>(
  tool: K,
  output: unknown,
  callId: string,
): readonly AnswerCard[] {
  const parsed = toolSchemas[tool].output.safeParse(output);
  if (!parsed.success) return [];
  return cardsFor(tool, parsed.data as ToolOutput<K>, { callId });
}

// What the adapter hands the evaluator when the model finishes. Without an evaluator, no
// `eval-result` is emitted.
export type EvaluateInput = {
  readonly cards: readonly AnswerCard[];
  readonly text: string;
  readonly ledger: RunLedgerSnapshot;
  readonly steps: readonly {
    readonly finishReason: FinishReason;
    readonly outputTokens: number | null;
  }[];
  readonly final: FinishReason;
  // Calls shown as `tool-error` that the ledger does not hold as failed: the SDK refused their
  // input before the tool ran, or the adapter refused a second draft.
  readonly refused: number;
};
export type Evaluate = (input: EvaluateInput) => {
  readonly checks: EvalCheck[];
  readonly verdict: Verdict;
};

export type AdapterOptions = {
  readonly stream: AsyncIterable<AdapterStreamPart>;
  readonly emitter: Emitter;
  readonly ledger: RunLedger;
  readonly evaluate?: Evaluate;
  // The tools this run gave the model; a call to any other name emits nothing. Absent, every tool.
  readonly offered?: ReadonlySet<string>;
  // Receives a provider's own error, which goes to the server log and never to the stream.
  readonly log?: (cause: unknown) => void;
};

// How the run ended, for the route's log line: `finished` on the model's `finish`, `failed` on an
// error, `aborted` on the SDK's `abort` part, `cut` when the stream closed without any of them.
// `step` is the last step started.
export type AdapterOutcome = {
  readonly end: "finished" | "failed" | "aborted" | "cut";
  readonly step: number;
};

export async function runAdapter(options: AdapterOptions): Promise<AdapterOutcome> {
  const { emitter, ledger } = options;
  const log =
    options.log ?? ((cause: unknown) => logError("live-adapter", "the live run failed", cause));
  const emit = emitter.emit;

  let step = 0;
  let aborted = false;
  let end: AdapterOutcome["end"] | null = null;
  let text = "";
  let refused = 0;
  let drafted = false;
  const cards: AnswerCard[] = [];
  const steps: { finishReason: FinishReason; outputTokens: number | null }[] = [];
  // The tool of each call already emitted, so its result names the same tool.
  const calls = new Map<string, ToolName>();

  const blocks = (list: readonly AnswerCard[]): void => {
    for (const card of list) {
      cards.push(card);
      emit({ type: "block", block: card });
    }
  };

  const consume = async (): Promise<void> => {
    for await (const part of options.stream) {
      if (emitter.ended()) {
        // Stop reading here rather than have the emitter refuse every remaining part.
        if (part.type !== "abort")
          log(new Error(`a '${part.type}' part arrived after the run ended`));
        break;
      }
      switch (part.type) {
        case "start-step": {
          step += 1;
          emit({ type: "step-start", step });
          break;
        }

        case "tool-call": {
          const tool = ToolNameSchema.safeParse(part.toolName);
          // The SDK follows an unknown tool with its own tool-error, which then finds no call here.
          if (!tool.success) break;
          if (options.offered !== undefined && !options.offered.has(tool.data)) break;
          calls.set(part.toolCallId, tool.data);
          emit({
            type: "tool-call",
            callId: part.toolCallId,
            step: step === 0 ? null : step,
            tool: tool.data,
            input: cappedInput(part.input),
          });
          break;
        }

        case "tool-result": {
          if (part.preliminary === true) break;
          const tool = calls.get(part.toolCallId);
          if (tool === undefined) break;
          const durationMs = ledger.get(part.toolCallId)?.durationMs ?? 0;

          if (tool === "draft_contact") {
            // No tool-result here: the draft waits for a person, and the browser emits the result
            // after `POST /api/contact`.
            const out = toolSchemas.draft_contact.output.safeParse(part.output);
            if (!out.success) break;
            if (drafted) {
              refused += 1;
              emit({
                type: "tool-error",
                callId: part.toolCallId,
                tool,
                message: ONE_DRAFT,
                durationMs,
              });
              break;
            }
            drafted = true;
            emit({
              type: "approval-request",
              callId: part.toolCallId,
              tool: "draft_contact",
              draft: out.data.draft,
            });
            blocks(cardsFor("draft_contact", out.data, { callId: part.toolCallId }));
            break;
          }

          const facts = resultFacts(tool, part.output);
          if (facts === null) {
            emit({
              type: "tool-error",
              callId: part.toolCallId,
              tool,
              message: "the tool's output did not match its schema",
              durationMs,
            });
            break;
          }
          emit({
            type: "tool-result",
            callId: part.toolCallId,
            tool,
            summary: facts.summary,
            durationMs,
            itemCount: facts.itemCount,
            sourceIds: [...facts.sourceIds],
          });
          blocks(cardsOf(tool, part.output, part.toolCallId));
          break;
        }

        case "tool-error": {
          const tool = calls.get(part.toolCallId);
          if (tool === undefined) break;
          const entry = ledger.get(part.toolCallId);
          if (entry === null) refused += 1;
          emit({
            type: "tool-error",
            callId: part.toolCallId,
            tool,
            message: entry !== null && !entry.ok ? entry.message : INPUT_REFUSED,
            durationMs: entry?.durationMs ?? 0,
          });
          break;
        }

        case "text-delta": {
          text += part.text;
          for (const piece of splitText(part.text)) emit({ type: "text-delta", text: piece });
          break;
        }

        case "finish-step": {
          const finishReason = finishReasonOf(part.finishReason);
          const outputTokens = count(part.usage.outputTokens);
          steps.push({ finishReason, outputTokens });
          emit({
            type: "step-finish",
            step,
            finishReason,
            usage: {
              inputTokens: count(part.usage.inputTokens),
              outputTokens,
              cachedInputTokens: count(part.usage.inputTokenDetails?.cacheReadTokens),
            },
          });
          break;
        }

        case "finish": {
          const final = finishReasonOf(part.finishReason);
          if (options.evaluate !== undefined) {
            const result = options.evaluate({
              cards,
              text,
              ledger: ledger.snapshot(),
              steps,
              final,
              refused,
            });
            emit({ type: "eval-result", checks: result.checks, verdict: result.verdict });
          }
          emit({
            type: "run-finish",
            usage: {
              inputTokens: count(part.totalUsage.inputTokens),
              outputTokens: count(part.totalUsage.outputTokens),
              steps: steps.length,
              finishReason: final,
            },
            totalMs: emitter.atMs(),
          });
          end = "finished";
          break;
        }

        case "error": {
          log(part.error);
          end = "failed";
          // No `runId`: only a failure to load a recording is a run of its own.
          emit({ type: "run-error", message: safeErrorMessage(part.error) });
          break;
        }

        // The visitor cancelled. Nothing failed, so nothing is emitted.
        case "abort": {
          aborted = true;
          break;
        }

        default:
          break;
      }
      if (aborted) break;
    }
  };

  try {
    await consume();
  } catch (cause) {
    log(cause);
    if (!emitter.ended()) emit({ type: "run-error", message: safeErrorMessage(cause) });
    return { end: "failed", step };
  }

  if (aborted) return { end: "aborted", step };
  // The provider closed early. A run-finish here would carry invented totals.
  if (!emitter.ended()) {
    emit({ type: "run-error", message: STREAM_ENDED_EARLY });
    return { end: "cut", step };
  }
  return { end: end ?? "failed", step };
}
