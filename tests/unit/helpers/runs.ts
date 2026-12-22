import { readFileSync } from "node:fs";
import path from "node:path";
import {
  AgentEventSchema,
  TraceSchema,
  type AgentEvent,
  type EvalCheck,
  type GateCheck,
  type Trace,
} from "../../../src/lib/schema";

// Whole runs for the run-state tests. The named fixtures are read from `tests/fixtures/*.json` and
// parsed with TraceSchema, so a test plays the events the state route plays. The contact runs below
// are built in code.

const FIXTURE_DIR = path.join(import.meta.dirname, "..", "..", "fixtures");

export const FIXTURE_NAMES = [
  "fit-run",
  "mcp-run",
  "gate-length-run",
  "gate-injection-run",
  "gate-on-topic-run",
  "gate-personal-data-run",
  "eval-schema-run",
  "eval-grounding-run",
  "eval-tool-use-run",
  "eval-completion-run",
  "tool-error-run",
  "contact-run",
  "error-after-cards-run",
  "declined-run",
] as const;

export type FixtureName = (typeof FIXTURE_NAMES)[number];

export function fixture(name: FixtureName): Trace {
  return TraceSchema.parse(
    JSON.parse(readFileSync(path.join(FIXTURE_DIR, `${name}.json`), "utf8")),
  );
}

// The player stamps a play number on each run-start's runId; every other field is the recorded one.
// This undoes the stamp so a played run can be compared with its file.
export function unstamped(events: readonly AgentEvent[]): AgentEvent[] {
  return events.map((event) =>
    event.type === "run-start" ? { ...event, runId: event.runId.replace(/#\d+$/, "") } : event,
  );
}

function eventsOf(name: FixtureName): AgentEvent[] {
  return [...fixture(name).events];
}

type Unsequenced<E> = E extends AgentEvent ? Omit<E, "seq"> : never;
export type Draft = Unsequenced<AgentEvent>;

export function sequence(events: readonly Draft[], from = 0): AgentEvent[] {
  return events.map((event, index) => AgentEventSchema.parse({ ...event, seq: from + index }));
}

export const PASSED_GATE: readonly GateCheck[] = [
  { name: "length", pass: true, detail: "43 of 300 characters" },
  { name: "injection", pass: true, detail: "no listed phrase" },
  { name: "on-topic", pass: true, detail: "matched 'solutions architect'" },
  { name: "personal-data", pass: true, detail: "no pattern matched" },
];

export const PASSED_EVAL: readonly EvalCheck[] = [
  { name: "schema", pass: true, detail: "every card parsed" },
  { name: "grounding", pass: true, detail: "every citation was returned" },
  { name: "tool-use", pass: true, detail: "four calls" },
  { name: "completion", pass: true, detail: "the run finished" },
];

const CONTACT_PROMPT = "How do I contact Robin?";

function start(runId: string, prompt: string, queryId: string | null): Draft {
  return { type: "run-start", atMs: 0, runId, mode: "replay", source: "web", prompt, queryId };
}

// The main run: three parallel calls in step 1, a read, one call in step 2, a third step that
// answers with three cards. Its run-finish carries one null token count.
export function fitRun(): AgentEvent[] {
  return eventsOf("fit-run");
}

// The gate refuses on its on-topic check alone; no step starts.
export function refusedRun(): AgentEvent[] {
  return eventsOf("gate-on-topic-run");
}

export function gateRun(check: GateCheck["name"]): AgentEvent[] {
  return eventsOf(`gate-${check}-run`);
}

// The evaluator fixture for one check: that check fails, the others pass.
export function evalRun(check: EvalCheck["name"]): AgentEvent[] {
  return eventsOf(`eval-${check}-run`);
}

// One call errors mid-step; the run continues and answers.
export function toolErrorRun(): AgentEvent[] {
  return eventsOf("tool-error-run");
}

// Two cards arrive with step 1's results, step 2 starts writing, and the provider fails: the run
// ends on its own run-error.
export function errorAfterCardsRun(): AgentEvent[] {
  return eventsOf("error-after-cards-run");
}

// The gate passes and the model's provider declines the first step (`content-filter`, no text, no
// call): the run finishes with no answer, which the board says.
export function declinedRun(): AgentEvent[] {
  return eventsOf("declined-run");
}

// An MCP call: no gate, no context, no step.
export function mcpRun(): AgentEvent[] {
  return eventsOf("mcp-run");
}

// The scripted contact run: it ends awaiting approval.
export function contactRun(): AgentEvent[] {
  return sequence([
    start("run-contact", CONTACT_PROMPT, "contact"),
    { type: "gate-result", atMs: 1, verdict: "pass", checks: [...PASSED_GATE] },
    { type: "context-ready", atMs: 1, promptChars: 21, toolCount: 5 },
    { type: "step-start", atMs: 2, step: 1 },
    {
      type: "tool-call",
      atMs: 2,
      callId: "k1",
      step: 1,
      tool: "draft_contact",
      input: { intent: "question" },
    },
    {
      type: "approval-request",
      atMs: 3,
      callId: "k1",
      tool: "draft_contact",
      draft: { intent: "question", name: "", email: "", message: "" },
    },
    {
      type: "step-finish",
      atMs: 3,
      step: 1,
      finishReason: "stop",
      usage: { inputTokens: null, outputTokens: null, cachedInputTokens: null },
    },
    { type: "eval-result", atMs: 4, checks: [...PASSED_EVAL], verdict: "verified" },
    {
      type: "run-finish",
      atMs: 4,
      usage: { inputTokens: null, outputTokens: null, steps: 1, finishReason: "stop" },
      totalMs: 4,
    },
  ]);
}

// What the browser emits after the contact run's run-finish.
export function contactApproved(): AgentEvent[] {
  const run = contactRun();
  return [
    ...run,
    ...sequence(
      [
        { type: "approval-response", atMs: 9000, callId: "k1", approved: true },
        {
          type: "tool-result",
          atMs: 9400,
          callId: "k1",
          tool: "draft_contact",
          summary: "Sent. He will reply by email.",
          durationMs: 400,
          itemCount: 0,
          sourceIds: [],
        },
      ],
      run.length,
    ),
  ];
}

export function contactSendFailed(): AgentEvent[] {
  const run = contactRun();
  return [
    ...run,
    ...sequence(
      [
        { type: "approval-response", atMs: 9000, callId: "k1", approved: true },
        {
          type: "tool-error",
          atMs: 9300,
          callId: "k1",
          tool: "draft_contact",
          message: "Contact is not connected yet; nothing was sent.",
          durationMs: 300,
        },
      ],
      run.length,
    ),
  ];
}

export function contactDenied(): AgentEvent[] {
  const run = contactRun();
  return [
    ...run,
    ...sequence(
      [{ type: "approval-response", atMs: 9000, callId: "k1", approved: false }],
      run.length,
    ),
  ];
}

export function asTrace(events: AgentEvent[], model: string | null = "claude-sonnet-5-5"): Trace {
  const first = events[0];
  if (first?.type !== "run-start") throw new Error("a run starts with run-start");
  return {
    queryId: first.queryId ?? "fit",
    recordedAt: "2026-12-03",
    model,
    prompt: first.prompt,
    sample: true,
    events,
  };
}

export function indexOf(events: readonly AgentEvent[], type: AgentEvent["type"], nth = 0): number {
  let seen = 0;
  for (const [index, event] of events.entries()) {
    if (event.type !== type) continue;
    if (seen === nth) return index;
    seen += 1;
  }
  throw new Error(`no ${type} number ${nth}`);
}
