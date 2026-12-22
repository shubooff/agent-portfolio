import { inspect } from "node:util";
import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentEventSchema, type AgentEvent } from "../../src/lib/schema";

// A provider that fails, with a real `APICallError` thrown from the mock model. Such an error
// carries the system prompt, the visitor's question, the response body and headers: none of it may
// reach the log.

const PROMPT = "What has he built? VISITOR-SECRET-7731";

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

function providerError(statusCode: number, retryable: boolean): APICallError {
  return new APICallError({
    message: `upstream said no to ${PROMPT}`,
    url: "https://api.anthropic.com/v1/messages",
    requestBodyValues: {
      system: "the system prompt",
      messages: [{ role: "user", content: PROMPT }],
    },
    statusCode,
    // Retried at once, so a retryable status ends the run without the SDK's backoff wait.
    responseHeaders: { "request-id": "req_011Test", "retry-after-ms": "0" },
    responseBody: JSON.stringify({ error: { message: `bad request: ${PROMPT}` } }),
    isRetryable: retryable,
  });
}

function failingModel(error: APICallError): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doStream: () => {
      throw error;
    },
  });
}

let lines: string[] = [];

beforeEach(() => {
  lines = [];
  const capture = (...args: unknown[]): void => {
    lines.push(
      args.map((arg) => (typeof arg === "string" ? arg : inspect(arg, { depth: 10 }))).join(" "),
    );
  };
  vi.spyOn(console, "error").mockImplementation(capture);
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "warn").mockImplementation(capture);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function run(): Promise<AgentEvent[]> {
  const response = await POST(
    new Request("http://localhost:3000/api/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json", Host: "localhost:3000" },
      body: JSON.stringify({ prompt: PROMPT }),
    }),
  );
  return (await response.text())
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => AgentEventSchema.parse(JSON.parse(line)));
}

describe("a provider error in the log", () => {
  it("logs the error's name, status and request id, and never the prompt or the provider's text", async () => {
    state.model = failingModel(providerError(400, false));
    const events = await run();
    expect(events.at(-1)?.type).toBe("run-error");
    const log = lines.join("\n");
    expect(log).toContain("APICallError");
    expect(log).toContain("400");
    expect(log).toContain("req_011Test");
    expect(log).not.toContain("VISITOR-SECRET-7731");
    expect(log).not.toContain("the system prompt");
    expect(log).not.toContain("upstream said no");
    expect(log).not.toContain("api.anthropic.com");
  });
});

// After its retries the SDK hands the adapter a `RetryError` whose status is on `lastError`, so the
// adapter has to look inside it.
describe("a provider status reaches the visitor's message", () => {
  it.each([
    [429, true, "The model is rate-limited right now. Try again in a moment."],
    [529, true, "The model provider is having trouble. Try again in a moment."],
    [500, true, "The model provider is having trouble. Try again in a moment."],
    [401, false, "The model key is not accepted."],
  ])("a %i ends the run with its own message", async (status, retryable, message) => {
    state.model = failingModel(providerError(status, retryable));
    const events = await run();
    const last = events.at(-1);
    expect(last).toMatchObject({ type: "run-error", message });
    expect(last !== undefined && "runId" in last).toBe(false);
    expect(JSON.stringify(events)).not.toContain("req_011Test");
  });
});
