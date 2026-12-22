import type { ToolName } from "@/lib/schema";

// The record of what the tools did in one run, keyed by call id. Create one per request, never at
// module scope: Vercel serves concurrent requests from one process, so a shared ledger would mix
// one visitor's tool results into another's.

export type LedgerEntry = {
  readonly callId: string;
  readonly tool: ToolName;
  readonly input: unknown;
  readonly durationMs: number;
} & (
  | { readonly ok: true; readonly output: unknown }
  | { readonly ok: false; readonly message: string }
);

export type RunLedgerSnapshot = readonly LedgerEntry[];

export type RunLedger = {
  readonly record: (
    callId: string,
    tool: ToolName,
    input: unknown,
    output: unknown,
    durationMs: number,
  ) => void;
  readonly fail: (
    callId: string,
    tool: ToolName,
    input: unknown,
    cause: unknown,
    durationMs: number,
  ) => void;
  // Null when `execute` never ran for the call (the SDK refused its input).
  readonly get: (callId: string) => LedgerEntry | null;
  readonly snapshot: () => RunLedgerSnapshot;
};

// The text of an error a tool threw, capped to the event's limit. It is this project's own message
// (a failed parse, a broken invariant), never a provider's.
export function toolErrorMessage(cause: unknown): string {
  const text = cause instanceof Error ? cause.message : String(cause);
  const trimmed = text.trim();
  if (trimmed.length === 0) return "The tool failed.";
  return trimmed.length > 300 ? `${trimmed.slice(0, 299)}…` : trimmed;
}

export function createRunLedger(): RunLedger {
  const entries = new Map<string, LedgerEntry>();

  return {
    record: (callId, tool, input, output, durationMs) => {
      entries.set(callId, { callId, tool, input, output, durationMs, ok: true });
    },
    fail: (callId, tool, input, cause, durationMs) => {
      entries.set(callId, {
        callId,
        tool,
        input,
        durationMs,
        ok: false,
        message: toolErrorMessage(cause),
      });
    },
    get: (callId) => entries.get(callId) ?? null,
    snapshot: () => [...entries.values()],
  };
}

// Wraps a tool's `execute` so the measured duration is the tool's own time. `performance.now()` is
// monotonic, so a clock sync during a run cannot make a duration negative.
export function measured<I, O>(
  name: ToolName,
  fn: (input: I) => Promise<O>,
  ledger: RunLedger,
): (input: I, options: { readonly toolCallId: string }) => Promise<O> {
  return async (input, options) => {
    const started = performance.now();
    const elapsed = (): number => Math.max(0, Math.round(performance.now() - started));
    try {
      const output = await fn(input);
      ledger.record(options.toolCallId, name, input, output, elapsed());
      return output;
    } catch (cause) {
      ledger.fail(options.toolCallId, name, input, cause, elapsed());
      throw cause;
    }
  };
}
