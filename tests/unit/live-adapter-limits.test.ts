import { isStepCount, streamText } from "ai";
import { describe, expect, it } from "vitest";
import { createRunLedger, type RunLedger } from "../../src/lib/agent/ledger";
import {
  type AdapterStreamPart,
  createEmitter,
  type Evaluate,
  runAdapter,
  STREAM_ENDED_EARLY,
} from "../../src/lib/agent/live-adapter";
import { liveTools } from "../../src/lib/agent/live-tools";
import { getRoles } from "../../src/lib/agent/tools";
import { AgentEventSchema, TOOL_CALL_INPUT_MAX_CHARS, type AgentEvent } from "../../src/lib/schema";
import { FIXTURE_NAMES, fixture } from "./helpers/runs";
import { scriptedModel, textStep, toolStep, usage } from "./helpers/mock-model";

// Size caps, call durations and the end of a run in the live adapter, over scripted streams and
// every fixture run.

// A stand-in evaluator: the adapter's ordering is what is under test, not the checks.
const evaluate: Evaluate = () => ({
  verdict: "verified",
  checks: [
    { name: "schema", pass: true, detail: "stand-in" },
    { name: "grounding", pass: true, detail: "stand-in" },
    { name: "tool-use", pass: true, detail: "stand-in" },
    { name: "completion", pass: true, detail: "stand-in" },
  ],
});

type Steps = Parameters<typeof scriptedModel>[0];

async function live(steps: Steps): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  const emitter = createEmitter({ write: (event) => events.push(event), log: () => {} });
  const ledger = createRunLedger();
  const tools = liveTools(ledger, { question: "What has he built?" });
  const result = streamText({
    model: scriptedModel(steps),
    prompt: "What has he built?",
    tools,
    stopWhen: isStepCount(4),
    maxOutputTokens: 1200,
    onError: () => {},
  });
  await runAdapter({
    stream: result.stream,
    emitter,
    ledger,
    evaluate,
    offered: new Set(Object.keys(tools)),
    log: () => {},
  });
  return events;
}

async function fed(
  parts: readonly AdapterStreamPart[],
  ledger: RunLedger = createRunLedger(),
): Promise<{ events: AgentEvent[]; logged: unknown[]; pulled: number }> {
  const events: AgentEvent[] = [];
  const logged: unknown[] = [];
  let pulled = 0;
  const emitter = createEmitter({
    write: (event) => events.push(event),
    log: (note) => logged.push(note),
  });
  async function* stream(): AsyncGenerator<AdapterStreamPart> {
    for (const part of parts) {
      pulled += 1;
      yield part;
    }
  }
  await runAdapter({ stream: stream(), emitter, ledger, evaluate, log: (c) => logged.push(c) });
  return { events, logged, pulled };
}

const types = (events: readonly AgentEvent[]): string[] => events.map((event) => event.type);
const finish = (reason = "stop"): AdapterStreamPart => ({
  type: "finish",
  finishReason: reason,
  totalUsage: { inputTokens: 10, outputTokens: 5 },
});

describe("size caps on streamed text and echoed input", () => {
  it("the event schema itself refuses an over-long text-delta and an over-long echoed input", () => {
    const base = { seq: 0, atMs: 0 };
    expect(
      AgentEventSchema.safeParse({ ...base, type: "text-delta", text: "a".repeat(1000) }).success,
    ).toBe(true);
    expect(
      AgentEventSchema.safeParse({ ...base, type: "text-delta", text: "a".repeat(1001) }).success,
    ).toBe(false);
    const call = { ...base, type: "tool-call", callId: "c", step: 1, tool: "get_skills" };
    const fits = { area: "x".repeat(TOOL_CALL_INPUT_MAX_CHARS - 11) };
    expect(JSON.stringify(fits).length).toBe(TOOL_CALL_INPUT_MAX_CHARS);
    expect(AgentEventSchema.safeParse({ ...call, input: fits }).success).toBe(true);
    const over = { area: "x".repeat(TOOL_CALL_INPUT_MAX_CHARS - 10) };
    expect(AgentEventSchema.safeParse({ ...call, input: over }).success).toBe(false);
  });

  it("splits a 2,500-character text part from the model into three events, and loses nothing", async () => {
    const long = "word ".repeat(500);
    const events = await live([textStep([long])]);
    const deltas = events.filter((event) => event.type === "text-delta");
    expect(deltas.map((event) => event.text.length)).toEqual([1000, 1000, 500]);
    expect(deltas.map((event) => event.text).join("")).toBe(long);
    expect(events.at(-1)?.type).toBe("run-finish");
  });

  it("echoes a 5,000-character tool input as null, and the run goes on to finish", async () => {
    const events = await live([
      toolStep([{ id: "big", tool: "get_skills", input: { area: "x".repeat(5000) } }]),
      textStep(["Nothing to show."]),
    ]);
    expect(events.find((event) => event.type === "tool-call")).toMatchObject({
      callId: "big",
      input: null,
    });
    // The tool's own schema refuses the input; the board shows that as the call's error.
    expect(events.find((event) => event.type === "tool-error")).toMatchObject({ callId: "big" });
    expect(events.some((event) => event.type === "run-error")).toBe(false);
    expect(events.at(-1)?.type).toBe("run-finish");
  });
});

describe("no events after run-finish", () => {
  it("the emitter refuses every event after a terminal one, and writes nothing", () => {
    for (const terminal of [
      {
        type: "run-finish",
        usage: { inputTokens: null, outputTokens: null, steps: 0, finishReason: null },
        totalMs: 0,
      } as const,
      { type: "run-error", message: "The live run failed before it finished." } as const,
    ]) {
      const written: AgentEvent[] = [];
      const notes: string[] = [];
      const emitter = createEmitter({ write: (e) => written.push(e), log: (n) => notes.push(n) });
      expect(emitter.emit(terminal)).not.toBeNull();
      expect(emitter.emit({ type: "text-delta", text: "late" })).toBeNull();
      expect(emitter.emit({ type: "run-error", message: "and again" })).toBeNull();
      expect(types(written)).toEqual([terminal.type]);
      expect(emitter.ended()).toBe(true);
      expect(notes).toHaveLength(2);
    }
  });

  it("the adapter stops reading the stream at the first part after the run ended", async () => {
    const { events, logged, pulled } = await fed([
      { type: "start-step" },
      finish(),
      finish(),
      { type: "error", error: new Error("late") },
      { type: "text-delta", text: "late" },
      {
        type: "tool-result",
        toolCallId: "late",
        toolName: "get_roles",
        output: {},
      },
    ]);
    expect(types(events)).toEqual(["step-start", "eval-result", "run-finish"]);
    // The second `finish` is read, logged and dropped, and nothing after it is pulled at all.
    expect(pulled).toBe(3);
    expect(logged).toHaveLength(1);
  });
});

describe("a dropped call does not move durations onto other calls", () => {
  it("gives each result its own call's duration when another call of the same tool was dropped", async () => {
    const output = await getRoles({});
    const ledger = createRunLedger();
    // The ledger saw two calls of get_roles; the stream told the board about the second one only.
    // Matching by tool name in arrival order would hand the second call the first call's 50 ms.
    ledger.record("dropped", "get_roles", {}, output, 50);
    ledger.record("kept", "get_roles", {}, output, 7);
    ledger.fail("failed", "get_roles", {}, new Error("the role is not in the content"), 3);
    const { events } = await fed(
      [
        { type: "start-step" },
        { type: "tool-call", toolCallId: "kept", toolName: "get_roles", input: {} },
        { type: "tool-call", toolCallId: "failed", toolName: "get_roles", input: {} },
        { type: "tool-result", toolCallId: "kept", toolName: "get_roles", output },
        { type: "tool-error", toolCallId: "failed", toolName: "get_roles" },
        // The dropped call's own result arrives too and finds no call: it emits nothing.
        { type: "tool-result", toolCallId: "dropped", toolName: "get_roles", output },
        finish(),
      ],
      ledger,
    );
    expect(events.find((e) => e.type === "tool-result")).toMatchObject({
      callId: "kept",
      durationMs: 7,
    });
    expect(events.find((e) => e.type === "tool-error")).toMatchObject({
      callId: "failed",
      durationMs: 3,
      message: "the role is not in the content",
    });
    expect(events.filter((e) => e.type === "tool-result")).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain("dropped");
  });
});

describe("eval-result and run-finish are always last", () => {
  const scripted: [string, Steps][] = [
    ["text only", [textStep(["He builds agents."])]],
    [
      "a tool, then text",
      [toolStep([{ id: "a", tool: "get_projects", input: {} }]), textStep(["Two projects."])],
    ],
    [
      "parallel calls of one tool",
      [
        toolStep([
          { id: "a", tool: "get_roles", input: {} },
          { id: "b", tool: "get_roles", input: { role: "lead" } },
        ]),
        textStep(["Roles."]),
      ],
    ],
    [
      "a contact draft",
      [
        toolStep([{ id: "d", tool: "draft_contact", input: { intent: "role" } }]),
        textStep(["A draft."]),
      ],
    ],
    [
      "an input the tool refuses",
      [toolStep([{ id: "bad", tool: "get_skills", input: { area: 42 } }]), textStep(["None."])],
    ],
    [
      "a tool that is not offered",
      [toolStep([{ id: "x", tool: "inspect_github", input: {} }]), textStep(["No such tool."])],
    ],
    ["a step cut off at the token limit", [textStep(["Cut"], usage(100, 1200), "length")]],
    ["a finish reason outside the union", [textStep(["Hm."], usage(100, 3), "interrupted")]],
    [
      "four steps, the step limit",
      [
        toolStep([{ id: "1", tool: "get_about", input: {} }]),
        toolStep([{ id: "2", tool: "get_skills", input: {} }]),
        toolStep([{ id: "3", tool: "get_projects", input: {} }]),
        toolStep([{ id: "4", tool: "get_roles", input: {} }]),
      ],
    ],
  ];

  const fedRuns: [string, AdapterStreamPart[]][] = [
    ["a finish with no steps", [finish()]],
    ["a second finish", [{ type: "start-step" }, finish(), finish("length")]],
    ["an error after finish", [{ type: "start-step" }, finish(), { type: "error", error: {} }]],
    ["text after finish", [{ type: "start-step" }, finish(), { type: "text-delta", text: "late" }]],
    [
      "a step event after finish",
      [
        { type: "start-step" },
        finish(),
        { type: "start-step" },
        {
          type: "finish-step",
          finishReason: "stop",
          usage: { inputTokens: 1, outputTokens: 1 },
        },
      ],
    ],
  ];

  function endsFinished(events: readonly AgentEvent[]): void {
    expect(types(events).slice(-2)).toEqual(["eval-result", "run-finish"]);
    expect(types(events).filter((type) => type === "eval-result")).toHaveLength(1);
    expect(
      types(events).filter((type) => type === "run-finish" || type === "run-error"),
    ).toHaveLength(1);
    expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index));
  }

  it.each(scripted)("over a scripted model run: %s", async (_name, steps) => {
    endsFinished(await live(steps));
  });

  it.each(fedRuns)("over a stream with %s", async (_name, parts) => {
    endsFinished((await fed(parts)).events);
  });

  it.each([
    [
      "a provider error mid-run",
      [
        { type: "start-step" },
        { type: "text-delta", text: "half" },
        { type: "error", error: { statusCode: 500 } },
        finish(),
      ],
    ],
    [
      "a stream that ends without finish",
      [{ type: "start-step" }, { type: "text-delta", text: "half" }],
    ],
  ] satisfies [string, AdapterStreamPart[]][])(
    "a run that fails ends on run-error alone, with no eval-result: %s",
    async (_name, parts) => {
      const { events } = await fed(parts);
      expect(events.at(-1)?.type).toBe("run-error");
      expect(types(events)).not.toContain("eval-result");
      expect(types(events)).not.toContain("run-finish");
    },
  );

  it("ends on run-error when the provider stream closes early, with no invented totals", async () => {
    // The SDK reports a provider stream with no `finish` as an error part of its own; a stream
    // that simply stops is the adapter's case, above, and carries the adapter's own message.
    const events = await live([[{ type: "stream-start", warnings: [] }]]);
    expect(events.at(-1)?.type).toBe("run-error");
    expect(types(events)).not.toContain("run-finish");
    const { events: stopped } = await fed([{ type: "start-step" }]);
    expect(stopped.at(-1)).toMatchObject({ type: "run-error", message: STREAM_ENDED_EARLY });
  });

  it.each(FIXTURE_NAMES)("over the fixture run %s", (name) => {
    const events = fixture(name).events;
    const terminal = types(events).filter((type) => type === "run-finish" || type === "run-error");
    expect(terminal).toHaveLength(1);
    expect(["run-finish", "run-error"]).toContain(events.at(-1)?.type);
    // A run the model answered ends on its evaluation, and a run that failed on run-error alone. A
    // refused gate and an MCP call have no model step to evaluate.
    if (events.at(-1)?.type === "run-error") {
      expect(types(events)).not.toContain("eval-result");
      expect(types(events)).not.toContain("run-finish");
    } else if (types(events).includes("context-ready")) endsFinished(events);
    else expect(types(events)).not.toContain("eval-result");
  });
});
