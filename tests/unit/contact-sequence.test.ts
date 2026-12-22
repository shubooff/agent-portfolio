import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { evaluate } from "@/lib/agent/evaluator";
import { gate } from "@/lib/agent/gate";
import { createRunLedger } from "@/lib/agent/ledger";
import { draftContact } from "@/lib/agent/tools";
import { registry } from "@/lib/content/registry";
import { contactQuery, contactSequence } from "@/lib/replay/contact-sequence";
import { reduceAll } from "@/lib/run/reducer";
import { initialState } from "@/lib/run/state";
import {
  TraceSchema,
  toolSchemas,
  type AgentConfig,
  type AgentEvent,
  type Trace,
} from "@/lib/schema";

// The scripted contact run parses as a trace, its verdicts are what the gate and the evaluator
// return, and no usage field is a number, because no model ran. The `contact-run` fixture is the
// same run written down.

const config = registry.config;

function only<T extends AgentEvent["type"]>(
  events: readonly AgentEvent[],
  type: T,
): Extract<AgentEvent, { type: T }>[] {
  return events.filter((event): event is Extract<AgentEvent, { type: T }> => event.type === type);
}

function one<T extends AgentEvent["type"]>(
  events: readonly AgentEvent[],
  type: T,
): Extract<AgentEvent, { type: T }> {
  const found = only(events, type);
  expect(found, type).toHaveLength(1);
  const event = found[0];
  if (event === undefined) throw new Error(`no ${type}`);
  return event;
}

// A clock that moves 5 ms each time it is read, so every offset is the emitter's measurement.
function steppingClock(): () => number {
  let ms = 1000;
  return () => {
    ms += 5;
    return ms;
  };
}

function contactRunFixture(): Trace {
  const raw: unknown = JSON.parse(
    readFileSync(new URL("../fixtures/contact-run.json", import.meta.url), "utf8"),
  );
  return TraceSchema.parse(raw);
}

describe("contactSequence", () => {
  it("parses as a trace in the table's order, and plays to awaiting approval", async () => {
    const trace = await contactSequence(config);
    expect(TraceSchema.safeParse(trace).success).toBe(true);
    expect(trace.events.map((event) => event.type)).toEqual([
      "run-start",
      "gate-result",
      "context-ready",
      "step-start",
      "tool-call",
      "approval-request",
      "step-finish",
      "eval-result",
      "run-finish",
    ]);
    const state = reduceAll(initialState(), trace.events);
    expect(state.status).toBe("awaiting-approval");
    expect(state.dropped).toBe(0);
  });

  it("starts the contact chip's query from the config: its prompt, its id, a replay from the web", async () => {
    const query = contactQuery(config);
    expect(query.id).toBe(config.tools.find((tool) => tool.name === "draft_contact")?.query);
    const trace = await contactSequence(config);
    expect(trace).toMatchObject({
      queryId: query.id,
      prompt: query.prompt,
      model: config.model.id,
    });
    expect(trace.sample).toBeUndefined();
    expect(trace.events[0]).toMatchObject({
      type: "run-start",
      mode: "replay",
      source: "web",
      prompt: query.prompt,
      queryId: query.id,
    });
    expect(one(trace.events, "context-ready")).toMatchObject({
      promptChars: query.prompt.trim().length,
      toolCount: registry.modelTools.length,
    });
  });

  it("its gate-result is what the gate returns for its prompt", async () => {
    const trace = await contactSequence(config);
    const shown = one(trace.events, "gate-result");
    expect(gate(trace.prompt, { maxPromptChars: config.model.maxPromptChars })).toEqual({
      verdict: shown.verdict,
      checks: shown.checks,
    });
    expect(shown.verdict).toBe("pass");
  });

  it("calls draft_contact with an input the tool accepts, and shows the draft it returns", async () => {
    const trace = await contactSequence(config);
    const call = one(trace.events, "tool-call");
    expect(call).toMatchObject({ tool: "draft_contact", step: 1 });
    const input = toolSchemas.draft_contact.input.parse(call.input);
    const output = await draftContact(input, { question: contactQuery(config).prompt.trim() });
    expect(one(trace.events, "approval-request")).toMatchObject({
      callId: call.callId,
      draft: output.draft,
    });
    // The visitor writes every field: the draft holds only the intent.
    expect(output.draft).toMatchObject({ name: "", email: "", message: "" });
  });

  it("its eval-result is what the evaluator returns over events 0 to 6", async () => {
    const trace = await contactSequence(config);
    const events = trace.events;
    const call = one(events, "tool-call");
    const ledger = createRunLedger();
    const input = toolSchemas.draft_contact.input.parse(call.input);
    ledger.record(
      call.callId,
      call.tool,
      call.input,
      await draftContact(input, { question: contactQuery(config).prompt.trim() }),
      0,
    );
    const shown = one(events, "eval-result");
    const result = evaluate({
      cards: [],
      text: "",
      ledger: ledger.snapshot(),
      steps: only(events, "step-finish").map((step) => ({
        finishReason: step.finishReason,
        outputTokens: step.usage.outputTokens,
      })),
      final: "stop",
      refused: 0,
      limits: { maxSteps: config.model.maxSteps, maxOutputTokens: config.model.maxOutputTokens },
    });
    expect(result).toEqual({ checks: shown.checks, verdict: shown.verdict });
    expect(shown.verdict).toBe("verified");
  });

  it("no usage field is a number: no model ran", async () => {
    const trace = await contactSequence(config);
    for (const step of only(trace.events, "step-finish")) {
      expect(step.usage).toEqual({
        inputTokens: null,
        outputTokens: null,
        cachedInputTokens: null,
      });
    }
    expect(one(trace.events, "run-finish").usage).toEqual({
      inputTokens: null,
      outputTokens: null,
      steps: 1,
      finishReason: "stop",
    });
  });

  it("measures atMs as it emits, from its own run-start", async () => {
    const trace = await contactSequence(config, { now: steppingClock() });
    const offsets = trace.events.map((event) => event.atMs);
    // Every event is written later on the clock than the one before it.
    offsets.slice(1).forEach((atMs, index) => {
      expect(atMs).toBeGreaterThan(offsets[index] ?? Number.POSITIVE_INFINITY);
    });
    // `totalMs` is read as `run-finish` is built, as the live endpoint reads it: after the verdict,
    // no later than the event's own offset.
    const finish = one(trace.events, "run-finish");
    const verdict = one(trace.events, "eval-result");
    expect(finish.totalMs).toBeGreaterThan(verdict.atMs);
    expect(finish.totalMs).toBeLessThanOrEqual(finish.atMs);

    // On the real clock the script takes next to no time, and the timeline says so.
    const real = await contactSequence(config);
    expect(one(real.events, "run-finish").totalMs).toBeLessThan(1000);
  });

  it("dates its envelope the day it ran", async () => {
    const trace = await contactSequence(config, { today: () => new Date("2026-12-05T10:00:00Z") });
    expect(trace.recordedAt).toBe("2026-12-05");
  });

  it("a contact prompt the gate refuses ends at the gate, with no step", async () => {
    const offTopic: AgentConfig = {
      ...config,
      featuredQueries: config.featuredQueries.map((query) =>
        query.id === contactQuery(config).id ? { ...query, prompt: "Tell me a joke" } : query,
      ),
    };
    const trace = await contactSequence(offTopic);
    expect(trace.events.map((event) => event.type)).toEqual([
      "run-start",
      "gate-result",
      "run-finish",
    ]);
    expect(one(trace.events, "gate-result").verdict).toBe("refuse");
    expect(one(trace.events, "run-finish").usage).toEqual({
      inputTokens: null,
      outputTokens: null,
      steps: 0,
      finishReason: null,
    });
  });
});

describe("contact-run is the sequence written down", () => {
  it("has the sequence's envelope and events, apart from the measured offsets", async () => {
    const fixture = contactRunFixture();
    const trace = await contactSequence(config);
    const timeless = (events: readonly AgentEvent[]): unknown[] =>
      events.map((event) => {
        const { atMs: _atMs, ...rest } = event;
        return "totalMs" in rest ? { ...rest, totalMs: null } : rest;
      });
    expect(fixture).toMatchObject({
      queryId: trace.queryId,
      prompt: trace.prompt,
      model: trace.model,
      sample: true,
    });
    expect(timeless(fixture.events)).toEqual(timeless(trace.events));
  });
});
