import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { registry } from "@/lib/content/registry";
import { traceProblems } from "@/lib/content/traces";
import { reduceAll } from "@/lib/run/reducer";
import { initialState } from "@/lib/run/state";
import { STATE_NAMES } from "@/lib/replay/fixture-states";
import { STATE_PRESETS } from "@/lib/replay/state-presets";
import {
  type AgentEvent,
  EvalCheckNameSchema,
  GateCheckNameSchema,
  TraceSchema,
} from "@/lib/schema";
import { FIXTURE_NAMES, fixture, indexOf } from "./helpers/runs";

// The fixture table matches the files, the state presets point at events that exist, and every gate
// and evaluator check has a fixture that fails it.

const DIR = path.join(import.meta.dirname, "..", "fixtures");

function onDisk(): string[] {
  return readdirSync(DIR)
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
    .toSorted();
}

function only<T extends AgentEvent["type"]>(
  events: readonly AgentEvent[],
  type: T,
): Extract<AgentEvent, { type: T }>[] {
  return events.filter((event): event is Extract<AgentEvent, { type: T }> => event.type === type);
}

describe("tests/fixtures/", () => {
  it("holds exactly the named fixtures of the table, and the helpers name the same set", () => {
    const expected = [
      "fit-run",
      "mcp-run",
      ...GateCheckNameSchema.options.map((check) => `gate-${check}-run`),
      ...EvalCheckNameSchema.options.map((check) => `eval-${check}-run`),
      "tool-error-run",
      "contact-run",
      "error-after-cards-run",
      "declined-run",
    ].toSorted();
    expect(onDisk()).toEqual(expected);
    expect([...FIXTURE_NAMES].toSorted()).toEqual(expected);
  });

  it.each(onDisk())("%s is a valid trace, marked sample, written in seq order", (name) => {
    const raw: unknown = JSON.parse(readFileSync(path.join(DIR, `${name}.json`), "utf8"));
    const parsed = TraceSchema.safeParse(raw);
    expect(parsed.success, parsed.error?.message).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.sample).toBe(true);
    expect(parsed.data.events.map((event) => event.seq)).toEqual(
      parsed.data.events.map((_, index) => index),
    );
  });

  it.each(FIXTURE_NAMES)("%s plays to the end through the reducer with nothing dropped", (name) => {
    const state = reduceAll(initialState(), fixture(name).events);
    // The contact run ends waiting for the visitor, and the run that fails after its cards on its
    // run-error. Every other run is done.
    const ends: Partial<Record<typeof name, string>> = {
      "contact-run": "awaiting-approval",
      "error-after-cards-run": "error",
    };
    expect(state.status).toBe(ends[name] ?? "finished");
    expect(state.dropped).toBe(0);
  });

  it.each(FIXTURE_NAMES)("%s cites only built tools and content that exists", (name) => {
    const problems = traceProblems(fixture(name), registry);
    // A refused or failed run is not a featured query: its query id names the fixture. That is
    // the one problem the registry check may report for it.
    const featured = registry.featured.some((query) => query.id === fixture(name).queryId);
    expect(problems).toEqual(
      featured ? [] : [`queryId '${fixture(name).queryId}' is not a featured query`],
    );
  });
});

describe("the named fixtures cover what the table says", () => {
  it("fit-run: gate pass, three parallel calls in step 1, one in step 2, cards, verified", () => {
    const { events } = fixture("fit-run");
    expect(only(events, "gate-result")[0]?.verdict).toBe("pass");
    const calls = only(events, "tool-call");
    expect(calls.filter((call) => call.step === 1).map((call) => call.tool)).toEqual([
      "get_roles",
      "get_skills",
      "get_projects",
    ]);
    expect(calls.filter((call) => call.step === 2)).toHaveLength(1);
    // The three calls of step 1 are all open before the first result: they run in parallel.
    expect(indexOf(events, "tool-call", 2)).toBeLessThan(indexOf(events, "tool-result"));
    // A read: step 1 finishes on tool calls and step 2 starts.
    expect(only(events, "step-finish")[0]?.finishReason).toBe("tool-calls");
    expect(only(events, "text-delta").length).toBeGreaterThan(0);
    expect(only(events, "block").length).toBeGreaterThan(0);
    expect(only(events, "eval-result")[0]?.verdict).toBe("verified");
    const finish = only(events, "run-finish")[0];
    expect([finish?.usage.inputTokens, finish?.usage.outputTokens]).toContain(null);
  });

  it("declined-run: gate pass, one step the provider ends on content-filter, no text or call", () => {
    const { events } = fixture("declined-run");
    expect(events.map((event) => event.type)).toEqual([
      "run-start",
      "gate-result",
      "context-ready",
      "step-start",
      "step-finish",
      "eval-result",
      "run-finish",
    ]);
    expect(only(events, "gate-result")[0]?.verdict).toBe("pass");
    expect(only(events, "step-finish")[0]?.finishReason).toBe("content-filter");
    expect(only(events, "step-finish")[0]?.usage.outputTokens).toBe(0);
    expect(only(events, "run-finish")[0]?.usage.finishReason).toBe("content-filter");
    const failed = only(events, "eval-result")[0]?.checks.filter((check) => !check.pass);
    expect(failed?.map((check) => check.name)).toEqual(["tool-use", "completion"]);
  });

  it("mcp-run: an MCP run-start, one get_skills call and result, run-finish", () => {
    const { events, model } = fixture("mcp-run");
    expect(model).toBeNull();
    expect(events.map((event) => event.type)).toEqual([
      "run-start",
      "tool-call",
      "tool-result",
      "run-finish",
    ]);
    expect(only(events, "run-start")[0]?.source).toBe("mcp");
    expect(only(events, "tool-call")[0]).toMatchObject({ tool: "get_skills", step: null });
  });

  it.each(GateCheckNameSchema.options)(
    "gate-%s-run: the gate refuses, that check fails, and the run ends with zero steps",
    (check) => {
      const { events } = fixture(`gate-${check}-run`);
      expect(events.map((event) => event.type)).toEqual(["run-start", "gate-result", "run-finish"]);
      const gate = only(events, "gate-result")[0];
      expect(gate?.verdict).toBe("refuse");
      const failed = gate?.checks.filter((item) => !item.pass).map((item) => item.name) ?? [];
      // The length fixture is a whitespace-only prompt, which holds no topic word either, so the
      // on-topic check fails beside it. Every other gate fixture fails on its own check alone.
      expect(failed).toEqual(check === "length" ? ["length", "on-topic"] : [check]);
      expect(only(events, "run-finish")[0]?.usage.steps).toBe(0);
    },
  );

  it.each(EvalCheckNameSchema.options)(
    "eval-%s-run: that check fails and the others pass",
    (check) => {
      const { events } = fixture(`eval-${check}-run`);
      const evaluation = only(events, "eval-result")[0];
      expect(evaluation?.checks.filter((item) => !item.pass).map((item) => item.name)).toEqual([
        check,
      ]);
      expect(evaluation?.verdict).toBe(check === "tool-use" ? "ungrounded" : "failed");
    },
  );

  it("eval-grounding-run cites an id no tool returned", () => {
    const { events } = fixture("eval-grounding-run");
    const returned = new Set(only(events, "tool-result").flatMap((result) => result.sourceIds));
    const cited = only(events, "text-delta").flatMap((delta) =>
      [...delta.text.matchAll(/\[([a-z0-9-]+)\]/g)].map((match) => match[1]),
    );
    expect(cited.some((id) => id !== undefined && !returned.has(id))).toBe(true);
  });

  it("contact-run: the scripted order, an empty draft, and no usage number", () => {
    const { events, queryId, prompt } = fixture("contact-run");
    expect(events.map((event) => event.type)).toEqual([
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
    const featured = registry.featured.find((query) => query.id === "contact");
    expect(queryId).toBe("contact");
    expect(prompt).toBe(featured?.prompt);
    expect(only(events, "context-ready")[0]?.promptChars).toBe(prompt.length);
    expect(only(events, "tool-call")[0]).toMatchObject({
      tool: "draft_contact",
      input: { intent: "question" },
    });
    expect(only(events, "approval-request")[0]?.draft).toMatchObject({
      name: "",
      email: "",
      message: "",
    });
    expect(only(events, "step-finish")[0]?.usage).toEqual({
      inputTokens: null,
      outputTokens: null,
      cachedInputTokens: null,
    });
    expect(only(events, "run-finish")[0]?.usage).toMatchObject({
      inputTokens: null,
      outputTokens: null,
      steps: 1,
    });
  });

  it("error-after-cards-run: cards with step 1's results, unfinished text, its own run-error", () => {
    const { events } = fixture("error-after-cards-run");
    // The model's cards arrive with its first step's tool results, before the error.
    const blocks = only(events, "block");
    expect(blocks.length).toBeGreaterThan(1);
    for (const block of blocks) {
      expect(events.indexOf(block)).toBeLessThan(indexOf(events, "step-finish"));
    }
    // Step 2 starts and writes, and never finishes: the run ends on its own run-error, with no
    // runId, no eval-result and no run-finish.
    expect(only(events, "step-start")).toHaveLength(2);
    expect(only(events, "step-finish")).toHaveLength(1);
    expect(indexOf(events, "text-delta", 1)).toBeGreaterThan(indexOf(events, "step-start", 1));
    expect(events.at(-1)).toMatchObject({ type: "run-error" });
    expect(only(events, "run-error")[0]?.runId).toBeUndefined();
    expect(only(events, "eval-result")).toHaveLength(0);
    expect(only(events, "run-finish")).toHaveLength(0);
  });

  it("tool-error-run: a tool-error mid-run; the run continues and ends with its verdict", () => {
    const { events } = fixture("tool-error-run");
    const error = indexOf(events, "tool-error");
    expect(error).toBeLessThan(indexOf(events, "step-finish"));
    expect(indexOf(events, "eval-result")).toBeGreaterThan(error);
    expect(only(events, "eval-result")[0]?.verdict).toBe("verified");
  });
});

describe("the state presets", () => {
  it("name every state once, and only fixtures that exist", () => {
    expect(Object.keys(STATE_PRESETS).toSorted()).toEqual([...STATE_NAMES].toSorted());
    for (const preset of Object.values(STATE_PRESETS)) {
      if (preset.fixture === null) {
        expect(preset.pause).toBeNull();
        continue;
      }
      const name = FIXTURE_NAMES.find((candidate) => candidate === preset.fixture);
      expect(name, preset.fixture).toBeDefined();
      if (name !== undefined && typeof preset.pause === "number") {
        expect(preset.pause).toBeLessThan(fixture(name).events.length);
      }
    }
  });

  it("running pauses on the third tool-call of step 1 of fit-run", () => {
    const { running } = STATE_PRESETS;
    expect(running.fixture).toBe("fit-run");
    const { events } = fixture("fit-run");
    expect(running.pause).toBe(indexOf(events, "tool-call", 2));
    const paused = typeof running.pause === "number" ? events[running.pause] : undefined;
    expect(paused).toMatchObject({ type: "tool-call", step: 1 });
  });

  it("follow the table's drawer column and fixtures", () => {
    const summary = Object.fromEntries(
      STATE_NAMES.map((name) => {
        const preset = STATE_PRESETS[name];
        return [
          name,
          [
            preset.fixture,
            preset.pause,
            preset.ui.drawerOpen ? preset.ui.tab : "closed",
            preset.ui.traceView,
            preset.boot,
          ],
        ];
      }),
    );
    expect(summary).toEqual({
      boot: [null, null, "closed", "events", true],
      idle: [null, null, "closed", "events", false],
      welcome: [null, null, "answer", "events", false],
      running: ["fit-run", 7, "closed", "events", false],
      answer: ["fit-run", "last", "answer", "events", false],
      trace: ["fit-run", "last", "trace", "json", false],
      mcp: ["mcp-run", "last", "mcp", "events", false],
      colophon: [null, null, "colophon", "events", false],
    });
  });
});
