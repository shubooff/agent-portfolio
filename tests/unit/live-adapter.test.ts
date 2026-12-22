import { isStepCount, streamText, type TextStreamPart, type ToolSet } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, expectTypeOf, it } from "vitest";
import { createEvaluate } from "../../src/lib/agent/evaluator";
import { createRunLedger } from "../../src/lib/agent/ledger";
import {
  type AdapterOutcome,
  type AdapterStreamPart,
  cappedInput,
  createEmitter,
  type Evaluate,
  finishReasonOf,
  INPUT_REFUSED,
  ONE_DRAFT,
  runAdapter,
  safeErrorMessage,
  splitText,
  STREAM_ENDED_EARLY,
} from "../../src/lib/agent/live-adapter";
import { liveTools, MAX_TOOL_CALLS } from "../../src/lib/agent/live-tools";
import type { AgentEvent } from "../../src/lib/schema";
import { scriptedModel, textStep, toolStep, usage } from "./helpers/mock-model";

// The adapter over real `result.stream` parts: the model is scripted, and the tools, the registry
// and the ledger are the real ones, so the parts are the SDK's own. Nothing reaches a network.

async function live(
  steps: Parameters<typeof scriptedModel>[0],
  evaluate?: Evaluate,
): Promise<AgentEvent[]> {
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
    offered: new Set(Object.keys(tools)),
    log: () => {},
    ...(evaluate === undefined ? {} : { evaluate }),
  });
  return events;
}

async function fed(parts: readonly AdapterStreamPart[]): Promise<{
  events: AgentEvent[];
  logged: unknown[];
}> {
  const events: AgentEvent[] = [];
  const logged: unknown[] = [];
  const emitter = createEmitter({
    write: (event) => events.push(event),
    log: (n) => logged.push(n),
  });
  async function* stream(): AsyncGenerator<AdapterStreamPart> {
    yield* parts;
  }
  await runAdapter({
    stream: stream(),
    emitter,
    ledger: createRunLedger(),
    log: (c) => logged.push(c),
  });
  return { events, logged };
}

const types = (events: readonly AgentEvent[]): string[] => events.map((event) => event.type);

describe("live-adapter: the SDK's parts", () => {
  it("accepts every TextStreamPart the SDK produces", () => {
    expectTypeOf<TextStreamPart<ToolSet>>().toExtend<AdapterStreamPart>();
  });

  it("maps a two-step run onto step events, a tool call, a result, cards, text and run-finish", async () => {
    const events = await live([
      toolStep([{ id: "call-1", tool: "get_projects", input: {} }], usage(120, 18, 64)),
      textStep(["He built ", "[x]."], usage(400, 30)),
    ]);
    expect(types(events)).toEqual([
      "step-start",
      "tool-call",
      "tool-result",
      ...events.filter((e) => e.type === "block").map(() => "block"),
      "step-finish",
      "step-start",
      "text-delta",
      "text-delta",
      "step-finish",
      "run-finish",
    ]);
    const call = events.find((e) => e.type === "tool-call");
    expect(call).toMatchObject({ callId: "call-1", step: 1, tool: "get_projects", input: {} });
    const result = events.find((e) => e.type === "tool-result");
    expect(result).toMatchObject({ callId: "call-1", tool: "get_projects" });
    expect(events.filter((e) => e.type === "block").length).toBeGreaterThan(0);

    const finishes = events.filter((e) => e.type === "step-finish");
    expect(finishes[0]).toMatchObject({
      step: 1,
      finishReason: "tool-calls",
      usage: { inputTokens: 120, outputTokens: 18, cachedInputTokens: 64 },
    });
    // No cache read reported is null, never 0.
    expect(finishes[1]).toMatchObject({
      step: 2,
      finishReason: "stop",
      usage: { inputTokens: 400, outputTokens: 30, cachedInputTokens: null },
    });
    expect(events.at(-1)).toMatchObject({
      type: "run-finish",
      usage: { inputTokens: 520, outputTokens: 48, steps: 2, finishReason: "stop" },
    });
    expect(events.map((e) => e.seq)).toEqual(events.map((_, index) => index));
  });

  it("keeps each of two parallel calls of one tool on its own call", async () => {
    const events = await live([
      toolStep([
        { id: "a", tool: "get_roles", input: {} },
        { id: "b", tool: "get_roles", input: { role: "lead" } },
      ]),
      textStep(["Done."]),
    ]);
    const results = events.filter((e) => e.type === "tool-result");
    expect(results.map((e) => e.callId).sort()).toEqual(["a", "b"]);
  });

  it("raises an approval with a draft card for draft_contact, and no tool-result", async () => {
    const events = await live([
      toolStep([{ id: "d", tool: "draft_contact", input: { intent: "role" } }]),
      textStep(["A draft is ready for you to review."]),
    ]);
    expect(events.some((e) => e.type === "tool-result")).toBe(false);
    const approval = events.find((e) => e.type === "approval-request");
    expect(approval).toMatchObject({
      callId: "d",
      tool: "draft_contact",
      draft: { intent: "role", name: "", email: "", message: "" },
    });
    const index = events.findIndex((e) => e.type === "approval-request");
    expect(events[index + 1]).toMatchObject({
      type: "block",
      block: { card: "draft", callId: "d" },
    });
  });

  it("raises one approval per run: a second draft_contact is a tool-error", async () => {
    const events = await live(
      [
        toolStep([
          { id: "d1", tool: "draft_contact", input: { intent: "role" } },
          { id: "d2", tool: "draft_contact", input: { intent: "question" } },
        ]),
        textStep(["A draft is ready for you to review."]),
      ],
      createEvaluate({ maxSteps: 4, maxOutputTokens: 1200 }),
    );
    expect(events.filter((e) => e.type === "approval-request")).toEqual([
      expect.objectContaining({ callId: "d1" }),
    ]);
    expect(events.filter((e) => e.type === "block")).toHaveLength(1);
    expect(events.find((e) => e.type === "tool-error")).toMatchObject({
      callId: "d2",
      tool: "draft_contact",
      message: ONE_DRAFT,
    });
    const result = events.find((e) => e.type === "eval-result");
    const toolUse =
      result?.type === "eval-result"
        ? result.checks.find((one) => one.name === "tool-use")
        : undefined;
    expect(toolUse).toMatchObject({ pass: true, detail: "a draft awaits a person · 1 tool error" });
  });

  it("maps an input the tool refuses to a tool-error on that call", async () => {
    const events = await live([
      toolStep([{ id: "bad", tool: "get_skills", input: { area: 42 } }]),
      textStep(["Nothing to show."]),
    ]);
    expect(events.find((e) => e.type === "tool-error")).toMatchObject({
      callId: "bad",
      tool: "get_skills",
      message: INPUT_REFUSED,
      durationMs: 0,
    });
  });

  it("counts a call the SDK refused in the evaluator's tool-use detail", async () => {
    const events = await live(
      [
        toolStep([
          { id: "ok", tool: "get_projects", input: {} },
          { id: "bad", tool: "get_skills", input: { area: 42 } },
        ]),
        textStep(["Nothing to show."]),
      ],
      createEvaluate({ maxSteps: 4, maxOutputTokens: 1200 }),
    );
    expect(events.filter((e) => e.type === "tool-error")).toHaveLength(1);
    const result = events.find((e) => e.type === "eval-result");
    const toolUse =
      result?.type === "eval-result"
        ? result.checks.find((one) => one.name === "tool-use")
        : undefined;
    expect(toolUse).toMatchObject({ pass: true, detail: "1 tool result · 1 tool error" });
  });

  it("stops running tools after the run's last allowed call", async () => {
    const calls = Array.from({ length: MAX_TOOL_CALLS + 2 }, (_, index) => ({
      id: `call-${index}`,
      tool: "get_lab" as const,
      input: {},
    }));
    const events = await live([toolStep(calls), textStep(["Two side projects."])]);
    expect(events.filter((e) => e.type === "tool-result")).toHaveLength(MAX_TOOL_CALLS);
    const refused = events.filter((e) => e.type === "tool-error");
    expect(refused).toHaveLength(2);
    expect(refused[0]).toMatchObject({ message: "this run has used all its tool calls" });
  });

  it("gives the model the six tools, get_lab among them, and a get_lab call cites each lab item", async () => {
    expect(Object.keys(liveTools(createRunLedger(), { question: "" }))).toEqual([
      "get_about",
      "get_skills",
      "get_projects",
      "get_roles",
      "get_lab",
      "draft_contact",
    ]);
    const events = await live([
      toolStep([{ id: "lab-1", tool: "get_lab", input: {} }]),
      textStep(["Two side projects."]),
    ]);
    expect(events.find((e) => e.type === "tool-result")).toMatchObject({
      callId: "lab-1",
      tool: "get_lab",
      summary: "2 lab items",
      itemCount: 2,
      sourceIds: ["lab-reading-agent", "lab-trail-planner"],
    });
    const blocks = events.filter((e) => e.type === "block");
    expect(blocks.map((e) => (e.type === "block" ? e.block.card : null))).toEqual(["lab", "lab"]);
  });

  it("emits nothing for a tool that does not exist, and the run goes on", async () => {
    const events = await live([
      toolStep([{ id: "x", tool: "inspect_github", input: {} }]),
      textStep(["No such tool."]),
    ]);
    expect(events.some((e) => e.type === "tool-call" || e.type === "tool-error")).toBe(false);
    expect(events.at(-1)?.type).toBe("run-finish");
  });
});

describe("live-adapter: the edges", () => {
  const finish = (reason: string): AdapterStreamPart => ({
    type: "finish",
    finishReason: reason,
    totalUsage: { inputTokens: undefined, outputTokens: undefined },
  });

  it("ends with run-error when the stream closes without finish, error or abort", async () => {
    const { events } = await fed([{ type: "start-step" }, { type: "text-delta", text: "half" }]);
    expect(events.at(-1)).toEqual(
      expect.objectContaining({ type: "run-error", message: STREAM_ENDED_EARLY }),
    );
  });

  it("turns an error part into one safe run-error without a runId", async () => {
    const { events, logged } = await fed([
      { type: "start-step" },
      { type: "error", error: { statusCode: 429, message: "req_abc secret text" } },
    ]);
    const last = events.at(-1);
    expect(last).toMatchObject({
      type: "run-error",
      message: safeErrorMessage({ statusCode: 429 }),
    });
    expect(last !== undefined && "runId" in last).toBe(false);
    expect(JSON.stringify(events)).not.toContain("req_abc");
    expect(logged.length).toBeGreaterThan(0);
  });

  it("emits nothing on abort and nothing after it", async () => {
    const { events } = await fed([{ type: "start-step" }, { type: "abort" }, finish("stop")]);
    expect(types(events)).toEqual(["step-start"]);
  });

  it("says how the run ended and the step it reached, for the route's log line", async () => {
    const outcome = async (parts: readonly AdapterStreamPart[]): Promise<AdapterOutcome> => {
      async function* stream(): AsyncGenerator<AdapterStreamPart> {
        yield* parts;
      }
      return runAdapter({
        stream: stream(),
        emitter: createEmitter({ write: () => {}, log: () => {} }),
        ledger: createRunLedger(),
        log: () => {},
      });
    };
    const step: AdapterStreamPart = { type: "start-step" };
    expect(await outcome([step, finish("stop")])).toEqual({ end: "finished", step: 1 });
    expect(await outcome([step, step, { type: "abort" }])).toEqual({ end: "aborted", step: 2 });
    expect(await outcome([step, { type: "error", error: new Error("x") }])).toEqual({
      end: "failed",
      step: 1,
    });
    expect(await outcome([step, { type: "text-delta", text: "half" }])).toEqual({
      end: "cut",
      step: 1,
    });
    // An abort that arrives after the run finished changes nothing.
    expect(await outcome([finish("stop"), { type: "abort" }])).toEqual({
      end: "finished",
      step: 0,
    });
    async function* throws(): AsyncGenerator<AdapterStreamPart> {
      yield step;
      throw new Error("the stream broke");
    }
    expect(
      await runAdapter({
        stream: throws(),
        emitter: createEmitter({ write: () => {}, log: () => {} }),
        ledger: createRunLedger(),
        log: () => {},
      }),
    ).toEqual({ end: "failed", step: 1 });
  });

  it("ends aborted on the SDK's own abort part when its signal fires mid-step", async () => {
    // A real `streamText` whose provider writes and then waits: the signal fires, the SDK stops
    // reading the provider, and its `abort` part ends the adapter with nothing emitted for it.
    const stop = new AbortController();
    const events: AgentEvent[] = [];
    const ledger = createRunLedger();
    const result = streamText({
      model: new MockLanguageModelV4({
        doStream: () =>
          Promise.resolve({
            stream: new ReadableStream({
              start(controller) {
                controller.enqueue({ type: "stream-start", warnings: [] });
                controller.enqueue({ type: "text-start", id: "t1" });
                controller.enqueue({ type: "text-delta", id: "t1", delta: "He built" });
                // Never more: a provider that stays silent.
              },
            }),
          }),
      }),
      prompt: "What has he built?",
      abortSignal: stop.signal,
      onError: () => {},
    });
    const emitter = createEmitter({
      write: (event) => {
        events.push(event);
        if (event.type === "text-delta") stop.abort();
      },
      log: () => {},
    });
    const outcome = await runAdapter({ stream: result.stream, emitter, ledger, log: () => {} });
    expect(outcome).toEqual({ end: "aborted", step: 1 });
    expect(types(events)).toEqual(["step-start", "text-delta"]);
  });

  it("refuses every part after the terminal event", async () => {
    const { events, logged } = await fed([finish("stop"), { type: "text-delta", text: "late" }]);
    expect(types(events)).toEqual(["run-finish"]);
    expect(logged.length).toBe(1);
  });

  it("maps null counts and an unknown finish reason", async () => {
    const { events } = await fed([finish("interrupted")]);
    expect(events[0]).toMatchObject({
      type: "run-finish",
      usage: { inputTokens: null, outputTokens: null, steps: 0, finishReason: "other" },
    });
    expect(finishReasonOf("length")).toBe("length");
  });

  it("runs the evaluator seam before run-finish when one is given", async () => {
    const events: AgentEvent[] = [];
    const emitter = createEmitter({ write: (event) => events.push(event) });
    async function* stream(): AsyncGenerator<AdapterStreamPart> {
      yield finish("stop");
    }
    await runAdapter({
      stream: stream(),
      emitter,
      ledger: createRunLedger(),
      evaluate: () => ({
        verdict: "ungrounded",
        checks: [
          { name: "schema", pass: true, detail: "0 outputs" },
          { name: "grounding", pass: true, detail: "no citations" },
          { name: "tool-use", pass: false, detail: "no tool result" },
          { name: "completion", pass: true, detail: "stop" },
        ],
      }),
    });
    expect(types(events)).toEqual(["eval-result", "run-finish"]);
  });

  it("splits long text without cutting it, and caps a long tool input", async () => {
    const long = "a".repeat(2500);
    expect(splitText(long).map((piece) => piece.length)).toEqual([1000, 1000, 500]);
    expect(splitText(long).join("")).toBe(long);
    // A surrogate pair is never split across two events.
    const emoji = `${"a".repeat(999)}😀b`;
    expect(splitText(emoji)).toEqual(["a".repeat(999), "😀b"]);
    expect(cappedInput({ q: "x".repeat(5000) })).toBeNull();
    expect(cappedInput({ q: "x" })).toEqual({ q: "x" });

    const { events } = await fed([{ type: "start-step" }, { type: "text-delta", text: long }]);
    expect(events.filter((e) => e.type === "text-delta")).toHaveLength(3);
  });

  it("gives safe messages for provider failures", () => {
    expect(safeErrorMessage({ statusCode: 503 })).toMatch(/provider/);
    expect(safeErrorMessage({ statusCode: 401 })).toMatch(/key/);
    expect(safeErrorMessage(new Error("raw provider text"))).toBe(
      "The live run failed before it finished.",
    );
  });
});
