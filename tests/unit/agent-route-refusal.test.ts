import { beforeEach, describe, expect, it, vi } from "vitest";
import { accumulate, type AnswerState, emptyAnswer } from "../../src/lib/run/answer";
import { reduce } from "../../src/lib/run/reducer";
import { answerPane, drawerStatus, runStateLabel } from "../../src/lib/run/selectors";
import { initialState, type RunState } from "../../src/lib/run/state";
import { AgentEventSchema, type AgentEvent } from "../../src/lib/schema";
import { declinedRun } from "./helpers/runs";
import { refusalStep, scriptedModel, toolStep, usage } from "./helpers/mock-model";

// The provider declines a run: its step ends with `content-filter` (Anthropic's `refusal` stop
// reason), with no text and no call. The page must say so in the same words as a replay of the
// `declined-run` fixture.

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

const REPLAY = declinedRun();
const PROMPT = REPLAY[0]?.type === "run-start" ? REPLAY[0].prompt : "";

async function run(prompt: string): Promise<AgentEvent[]> {
  const response = await POST(
    new Request("http://localhost/api/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json", Host: "localhost:3000" },
      body: JSON.stringify({ prompt }),
    }),
  );
  expect(response.status).toBe(200);
  return (await response.text())
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => AgentEventSchema.parse(JSON.parse(line)));
}

// The run state and the accumulator, fed as the browser's provider feeds them.
function fold(events: readonly AgentEvent[]): { run: RunState; answer: AnswerState } {
  let run = initialState();
  let answer = emptyAnswer();
  for (const event of events) {
    if (event.type === "text-delta" || event.type === "block") {
      answer = accumulate(answer, event, run);
    } else run = reduce(run, event);
  }
  return { run, answer };
}

// What the page shows for a finished run: the top bar, the status line and the Answer tab.
function shown(events: readonly AgentEvent[]): unknown {
  const { run: folded, answer } = fold(events);
  return {
    label: runStateLabel(folded),
    status: drawerStatus(folded),
    pane: answerPane(folded, answer),
  };
}

beforeEach(() => {
  state.env.LIVE_AGENT = "on";
  state.env.ANTHROPIC_API_KEY = "test-key";
  state.env.VERCEL_ENV = undefined;
  state.env.VERCEL = undefined;
  state.env.NODE_ENV = "development";
});

describe("POST /api/agent · a provider refusal", () => {
  it("streams the refusal as step-finish and run-finish with content-filter, and no call", async () => {
    state.model = scriptedModel([refusalStep()]);
    const events = await run(PROMPT);
    expect(events.map((event) => event.type)).toEqual([
      "run-start",
      "gate-result",
      "context-ready",
      "step-start",
      "step-finish",
      "eval-result",
      "run-finish",
    ]);
    const finish = events.find((event) => event.type === "step-finish");
    expect(finish).toMatchObject({ step: 1, finishReason: "content-filter" });
    expect(finish?.type === "step-finish" ? finish.usage.outputTokens : null).toBe(0);
    const evaluation = events.find((event) => event.type === "eval-result");
    if (evaluation?.type !== "eval-result") throw new Error("no eval-result");
    expect(evaluation.verdict).toBe("ungrounded");
    expect(evaluation.checks.filter((check) => !check.pass).map((check) => check.name)).toEqual([
      "tool-use",
      "completion",
    ]);
    expect(events.at(-1)).toMatchObject({
      type: "run-finish",
      usage: { steps: 1, finishReason: "content-filter" },
    });
  });

  it("reads on the board as declined, in the words the replay fixture gives", async () => {
    state.model = scriptedModel([refusalStep()]);
    const live = await run(PROMPT);
    expect(live[0]).toMatchObject({ type: "run-start", mode: "live" });
    const page = shown(live);
    expect(page).toMatchObject({
      label: { s: "done", text: "declined" },
      status: expect.stringMatching(/^declined · completion: final reason content-filter · /),
      pane: { kind: "declined", prompt: PROMPT, cards: [] },
    });
    // A replay of the same refusal shows exactly the same.
    expect(page).toEqual(shown(REPLAY));
  });

  it("keeps the cards of a run declined after its tools, and not the text it began", async () => {
    state.model = scriptedModel([
      toolStep([{ id: "call-1", tool: "get_projects", input: {} }]),
      refusalStep(["He built "], usage(900, 3)),
    ]);
    const events = await run("What has he built?");
    const { run: folded, answer } = fold(events);
    expect(runStateLabel(folded)).toEqual({ s: "done", text: "declined" });
    const pane = answerPane(folded, answer);
    if (pane.kind !== "declined") throw new Error(`the pane is ${pane.kind}`);
    expect(pane.cards.length).toBeGreaterThan(0);
    expect(pane.checks.map((check) => check.name)).toEqual(["completion"]);
    expect(pane.checks[0]?.detail).toMatch(/^final reason content-filter · 2 \/ \d+ steps/);
  });
});
