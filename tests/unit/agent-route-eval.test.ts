import { beforeEach, describe, expect, it, vi } from "vitest";
import config from "../sample-site/agent.config";
import { getProjects } from "../../src/lib/agent/tools";
import { AgentEventSchema, type AgentEvent, type EvalCheck } from "../../src/lib/schema";
import { scriptedModel, textStep, toolStep, usage } from "./helpers/mock-model";

// A live run ends on `eval-result` and then `run-finish`, with the checks the evaluator gives for
// what the run did. Only the environment, the limits and the provider are mocked.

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

function evaluation(events: readonly AgentEvent[]): Extract<AgentEvent, { type: "eval-result" }> {
  expect(events.slice(-2).map((event) => event.type)).toEqual(["eval-result", "run-finish"]);
  const found = events.at(-2);
  if (found?.type !== "eval-result") throw new Error("no eval-result");
  return found;
}

function failing(checks: readonly EvalCheck[]): string[] {
  return checks.filter((check) => !check.pass).map((check) => check.name);
}

beforeEach(() => {
  state.env.LIVE_AGENT = "on";
  state.env.ANTHROPIC_API_KEY = "test-key";
  state.env.VERCEL_ENV = undefined;
  state.env.VERCEL = undefined;
  state.env.NODE_ENV = "development";
});

describe("POST /api/agent · the evaluator", () => {
  it("the content has a project for these runs to cite", () => {
    expect(PROJECT).toMatch(/^project-/);
  });

  it("a run that cites what its tool returned is verified, against the config's limits", async () => {
    state.model = scriptedModel([
      toolStep([{ id: "call-1", tool: "get_projects", input: {} }]),
      textStep([`He built [${PROJECT}].`], usage(300, 40)),
    ]);
    const result = evaluation(await run());
    expect(failing(result.checks)).toEqual([]);
    expect(result.verdict).toBe("verified");
    expect(result.checks.find((check) => check.name === "completion")?.detail).toBe(
      `final reason stop · 2 / ${String(config.model.maxSteps)} steps · largest step 40 / ${String(
        config.model.maxOutputTokens,
      )} tokens`,
    );
  });

  it("a run that cites nothing its tool returned fails grounding", async () => {
    state.model = scriptedModel([
      toolStep([{ id: "call-1", tool: "get_projects", input: {} }]),
      textStep(["He built things."]),
    ]);
    const result = evaluation(await run());
    expect(failing(result.checks)).toEqual(["grounding"]);
    expect(result.verdict).toBe("failed");
  });

  it("a run that answers without a tool is ungrounded", async () => {
    state.model = scriptedModel([textStep(["He is a good fit."])]);
    const result = evaluation(await run());
    expect(failing(result.checks)).toEqual(["tool-use"]);
    expect(result.verdict).toBe("ungrounded");
  });

  it("a run cut off by the token limit fails completion", async () => {
    state.model = scriptedModel([
      toolStep([{ id: "call-1", tool: "get_projects", input: {} }]),
      textStep([`He built [${PROJECT}]`], usage(300, config.model.maxOutputTokens), "length"),
    ]);
    const result = evaluation(await run());
    expect(failing(result.checks)).toEqual(["completion"]);
    expect(result.verdict).toBe("failed");
  });
});
