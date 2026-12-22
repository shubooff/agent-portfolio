import type { AgentEvent } from "@/lib/schema";

// The Trace tab's rows, JSON and totals, formatted from the events. Nothing here sums, counts or
// times anything the events did not carry.

export type TraceRow = {
  // The type keeps an event with a repeated `seq` from sharing a key.
  readonly key: string;
  // The event's own `atMs`, not the time it was played.
  readonly t: string;
  readonly type: AgentEvent["type"];
  readonly detail: string;
};

type Check = { readonly name: string; readonly pass: boolean; readonly detail: string };

// A passing check shows only its name. A failing one keeps its detail.
function checks(verdict: string, list: readonly Check[]): string {
  const parts = list.map((check) =>
    check.pass ? `${check.name} ✓` : `${check.name} ✗ ${check.detail}`,
  );
  return [verdict, ...parts].join(" · ");
}

// A tool's input is `unknown`, so guard against a value `JSON.stringify` cannot write.
function compact(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "null";
  } catch {
    return "null";
  }
}

export function traceDetail(event: AgentEvent): string {
  switch (event.type) {
    case "run-start":
      return `“${event.prompt}” · ${event.queryId ?? event.source}`;
    case "gate-result":
      return checks(event.verdict, event.checks);
    case "context-ready":
      return `${event.promptChars} chars · ${event.toolCount} tools`;
    case "step-start":
      return `step ${event.step}`;
    case "tool-call":
      return `${event.callId} ${event.tool} ${compact(event.input)}`;
    case "tool-result":
      return `${event.callId} ${event.tool} → ${event.summary} · ${event.itemCount} items · ${event.durationMs} ms`;
    case "tool-error":
      return `${event.callId} ${event.tool} ✗ ${event.message} · ${event.durationMs} ms`;
    case "step-finish":
      return `step ${event.step} · ${event.finishReason}`;
    case "approval-request":
      return `${event.callId} ${event.tool} · ${event.draft.intent}`;
    case "approval-response":
      return `${event.callId} · ${event.approved ? "approved" : "denied"}`;
    case "text-delta":
      return event.text;
    case "block":
      return `${event.block.card} · ${event.block.id}`;
    case "eval-result":
      return checks(event.verdict, event.checks);
    case "run-finish":
      return `${event.usage.steps} steps · ${event.totalMs} ms`;
    case "run-error":
      return event.message;
  }
}

export function traceRow(event: AgentEvent): TraceRow {
  return {
    key: `${event.seq}-${event.type}`,
    t: `${event.atMs}ms`,
    type: event.type,
    detail: traceDetail(event),
  };
}

// One piece of a JSON line: a key, a string, a number, or the punctuation and literals between
// them.
export type JsonToken = { readonly kind: "k" | "s" | "n" | "p"; readonly text: string };

function push(tokens: JsonToken[], kind: JsonToken["kind"], text: string): void {
  const last = tokens.at(-1);
  if (kind === "p" && last !== undefined && last.kind === "p") {
    tokens[tokens.length - 1] = { kind: "p", text: last.text + text };
    return;
  }
  tokens.push({ kind, text });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Walks a value as `JSON.stringify` would, so the joined tokens are exactly its output.
function walk(value: unknown, tokens: JsonToken[]): void {
  if (typeof value === "string") {
    push(tokens, "s", JSON.stringify(value));
    return;
  }
  if (typeof value === "number") {
    push(tokens, Number.isFinite(value) ? "n" : "p", JSON.stringify(value));
    return;
  }
  if (Array.isArray(value)) {
    push(tokens, "p", "[");
    value.forEach((item: unknown, index) => {
      if (index > 0) push(tokens, "p", ",");
      if (item === undefined || typeof item === "function" || typeof item === "symbol") {
        push(tokens, "p", "null");
      } else {
        walk(item, tokens);
      }
    });
    push(tokens, "p", "]");
    return;
  }
  if (isRecord(value)) {
    push(tokens, "p", "{");
    let first = true;
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined || typeof item === "function" || typeof item === "symbol") continue;
      if (!first) push(tokens, "p", ",");
      first = false;
      push(tokens, "k", JSON.stringify(key));
      push(tokens, "p", ":");
      walk(item, tokens);
    }
    push(tokens, "p", "}");
    return;
  }
  // true, false, null.
  push(tokens, "p", JSON.stringify(value) ?? "null");
}

// `seq`, `atMs` and `type` come first, and the other fields keep their order.
export function orderedEvent(event: AgentEvent): Readonly<Record<string, unknown>> {
  const { seq, atMs, type, ...rest } = event;
  return { seq, atMs, type, ...rest };
}

export function jsonTokens(event: AgentEvent): readonly JsonToken[] {
  const tokens: JsonToken[] = [];
  walk(orderedEvent(event), tokens);
  return tokens;
}

export type TraceTotal = { readonly name: string; readonly value: string };

// Null before `run-finish`. A missing token count or finish reason is an empty cell, never 0.
export function traceTotals(events: readonly AgentEvent[]): readonly TraceTotal[] | null {
  const finish = events.find((event) => event.type === "run-finish");
  if (finish === undefined || finish.type !== "run-finish") return null;
  const cell = (value: number | string | null): string => (value === null ? "" : String(value));
  return [
    { name: "inputTokens", value: cell(finish.usage.inputTokens) },
    { name: "outputTokens", value: cell(finish.usage.outputTokens) },
    { name: "steps", value: cell(finish.usage.steps) },
    { name: "finishReason", value: cell(finish.usage.finishReason) },
    { name: "totalMs", value: cell(finish.totalMs) },
  ];
}

export function droppedLine(dropped: number, words: string): string | null {
  return dropped > 0 ? `dropped ${dropped} · ${words}` : null;
}
