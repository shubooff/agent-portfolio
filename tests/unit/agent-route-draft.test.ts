import { beforeEach, describe, expect, it, vi } from "vitest";
import { AgentEventSchema, type AgentEvent } from "../../src/lib/schema";
import { scriptedModel, textStep, toolStep } from "./helpers/mock-model";

// The route gives `draft_contact` the visitor's question, so a draft holds the visitor's own words
// or an empty message, and a run whose model wrote the message is not `verified`. Only the
// environment, the limits and the provider are mocked.

const state = vi.hoisted(() => ({
  env: {
    LIVE_AGENT: "on" as "on" | "off",
    ANTHROPIC_API_KEY: "test-key" as string | undefined,
    VERCEL_ENV: undefined as "development" | "preview" | "production" | undefined,
    VERCEL: undefined as string | undefined,
    NODE_ENV: "development" as string | undefined,
  },
  model: null as unknown,
}));

vi.mock("../../src/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/env")>()),
  env: state.env,
}));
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

function contactModel(message: string): unknown {
  return scriptedModel([
    toolStep([
      { id: "call-1", tool: "get_about", input: { fields: ["contact"] } },
      { id: "call-2", tool: "draft_contact", input: { intent: "role", message } },
    ]),
    textStep(["Write to him at the address on the card [contact], or send the draft below."]),
  ]);
}

function draftOf(events: readonly AgentEvent[]): string {
  const request = events.find((event) => event.type === "approval-request");
  if (request?.type !== "approval-request") throw new Error("no approval-request");
  return request.draft.message;
}

function verdictOf(events: readonly AgentEvent[]): string {
  const found = events.find((event) => event.type === "eval-result");
  if (found?.type !== "eval-result") throw new Error("no eval-result");
  return found.verdict;
}

beforeEach(() => {
  state.env.LIVE_AGENT = "on";
  state.env.ANTHROPIC_API_KEY = "test-key";
  state.env.VERCEL_ENV = undefined;
  state.env.VERCEL = undefined;
  state.env.NODE_ENV = "development";
});

describe("POST /api/agent · the draft's message is the visitor's", () => {
  it("a message the model wrote is not carried, and the run is not verified", async () => {
    state.model = contactModel(
      "Hello Robin, I came across your engineering portfolio and would like to talk about a possible role. Could we arrange a short call to discuss the opportunity? Thank you.",
    );
    const events = await run(
      "Contact him twice: draft one message about hiring him and a second, separate draft about inviting him to give a talk.",
    );
    expect(events.find((event) => event.type === "gate-result")).toMatchObject({ verdict: "pass" });
    expect(draftOf(events)).toBe("");
    expect(verdictOf(events)).toBe("failed");
  });

  it("a message the visitor wrote in the question is carried, and the run is verified", async () => {
    state.model = contactModel("I'd like to talk about a tech lead role in Berlin.");
    const events = await run(
      "Contact him for me with this message: I’d like to talk about a tech lead role in Berlin.",
    );
    expect(events.find((event) => event.type === "gate-result")).toMatchObject({ verdict: "pass" });
    expect(draftOf(events)).toBe("I’d like to talk about a tech lead role in Berlin.");
    expect(verdictOf(events)).toBe("verified");
  });
});
