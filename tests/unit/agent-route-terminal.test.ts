import { beforeEach, describe, expect, it, vi } from "vitest";
import config from "../sample-site/agent.config";
import type { AdapterStreamPart } from "../../src/lib/agent/live-adapter";
import { getProjects } from "../../src/lib/agent/tools";
import { AgentEventSchema, type AgentEvent } from "../../src/lib/schema";
import { scriptedModel, textStep, toolStep, usage } from "./helpers/mock-model";

// Every NDJSON body that finishes ends on `eval-result` then `run-finish`, with nothing after. To
// send parts after `finish`, which a provider never should, `streamText` is replaced by one that
// hands the route exactly those parts.

const state = vi.hoisted(() => ({
  env: {
    LIVE_AGENT: "on" as "on" | "off",
    ANTHROPIC_API_KEY: "test-key" as string | undefined,
    VERCEL_ENV: undefined as "development" | "preview" | "production" | undefined,
    // A local development server, where live runs are allowed.
    VERCEL: undefined as string | undefined,
    NODE_ENV: "development" as string | undefined,
  },
  model: null as unknown,
  hostile: null as readonly unknown[] | null,
}));

vi.mock("../../src/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/env")>()),
  env: state.env,
}));
// The shared limits have their own suite (tests/unit/limits.test.ts); here they let every run through.
vi.mock("../../src/lib/agent/limits", () => ({
  checkLimits: () =>
    Promise.resolve({
      ok: true,
      reservation: { key: null, tokens: 0 },
    }),
  settleAfterResponse: () => {},
}));
vi.mock("@ai-sdk/anthropic", () => ({ createAnthropic: () => () => state.model }));
vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    streamText: (options: Parameters<typeof actual.streamText>[0]) => {
      const parts = state.hostile;
      if (parts === null) return actual.streamText(options);
      async function* stream(): AsyncGenerator<unknown> {
        for (const part of parts ?? []) yield part;
      }
      return { stream: stream() };
    },
  };
});

const { POST } = await import("../../src/app/api/agent/route");

const PROJECT = (await getProjects({ detail: false })).projects[0]?.id ?? "";

async function run(): Promise<AgentEvent[]> {
  const response = await POST(
    new Request("http://localhost/api/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json", Host: "localhost:3000" },
      body: JSON.stringify({ prompt: "What has he built?" }),
    }),
  );
  expect(response.status).toBe(200);
  return (await response.text())
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => AgentEventSchema.parse(JSON.parse(line)));
}

const types = (events: readonly AgentEvent[]): string[] => events.map((event) => event.type);

function endsFinished(events: readonly AgentEvent[]): void {
  expect(types(events).slice(-2)).toEqual(["eval-result", "run-finish"]);
  expect(types(events).filter((type) => type === "eval-result")).toHaveLength(1);
  expect(
    types(events).filter((type) => type === "run-finish" || type === "run-error"),
  ).toHaveLength(1);
  expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index));
}

const finish = (reason = "stop"): AdapterStreamPart => ({
  type: "finish",
  finishReason: reason,
  totalUsage: { inputTokens: 10, outputTokens: 5 },
});
const stepFinish: AdapterStreamPart = {
  type: "finish-step",
  finishReason: "stop",
  usage: { inputTokens: 10, outputTokens: 5 },
};

beforeEach(() => {
  state.env.LIVE_AGENT = "on";
  state.env.ANTHROPIC_API_KEY = "test-key";
  state.env.VERCEL_ENV = undefined;
  state.env.VERCEL = undefined;
  state.env.NODE_ENV = "development";
  state.hostile = null;
});

describe("POST /api/agent · eval-result and run-finish are last, with the evaluator", () => {
  it.each([
    [
      "one tool call, then the answer",
      [
        toolStep([{ id: "call-1", tool: "get_projects", input: {} }]),
        textStep([`He built [${PROJECT}].`]),
      ],
    ],
    ["an answer with no tool", [textStep(["He builds things."])]],
    [
      "an answer cut off by the token limit",
      [
        toolStep([{ id: "call-1", tool: "get_projects", input: {} }]),
        textStep([`He built [${PROJECT}]`], usage(300, config.model.maxOutputTokens), "length"),
      ],
    ],
    [
      "two parallel calls of one tool",
      [
        toolStep([
          { id: "call-1", tool: "get_projects", input: {} },
          { id: "call-2", tool: "get_projects", input: { detail: true } },
        ]),
        textStep([`He built [${PROJECT}].`]),
      ],
    ],
    [
      "the step limit",
      [
        toolStep([{ id: "1", tool: "get_about", input: {} }]),
        toolStep([{ id: "2", tool: "get_skills", input: {} }]),
        toolStep([{ id: "3", tool: "get_projects", input: {} }]),
        toolStep([{ id: "4", tool: "get_roles", input: {} }]),
      ],
    ],
  ])("over a scripted model run: %s", async (_name, steps) => {
    state.model = scriptedModel(steps);
    endsFinished(await run());
  });
});

describe("POST /api/agent · nothing after run-finish, with the evaluator", () => {
  it.each([
    ["a second finish", [{ type: "start-step" }, stepFinish, finish(), finish("length")]],
    [
      "an error after finish",
      [{ type: "start-step" }, stepFinish, finish(), { type: "error", error: {} }],
    ],
    [
      "text after finish",
      [{ type: "start-step" }, stepFinish, finish(), { type: "text-delta", text: "late" }],
    ],
    [
      "a step after finish",
      [{ type: "start-step" }, stepFinish, finish(), { type: "start-step" }, stepFinish],
    ],
  ] satisfies [string, AdapterStreamPart[]][])("a stream with %s", async (_name, parts) => {
    state.hostile = parts;
    const events = await run();
    endsFinished(events);
    expect(types(events)).not.toContain("text-delta");
    expect(types(events).filter((type) => type === "step-start")).toHaveLength(1);
  });
});
