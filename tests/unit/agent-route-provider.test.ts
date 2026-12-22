import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentEventSchema, type AgentEvent } from "../../src/lib/schema";

// `@ai-sdk/anthropic` reads `ANTHROPIC_BASE_URL` from `process.env` when it is given no `baseURL`,
// which would send the key wherever that variable points, so the route passes Anthropic's URL
// explicitly. `fetch` is stubbed: no request leaves the process.

const state = vi.hoisted(() => ({
  env: {
    LIVE_AGENT: "on" as "on" | "off",
    ANTHROPIC_API_KEY: "dummy-not-a-key" as string | undefined,
    VERCEL_ENV: undefined as "development" | "preview" | "production" | undefined,
    VERCEL: undefined as string | undefined,
    NODE_ENV: "development" as string | undefined,
  },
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

const { POST } = await import("../../src/app/api/agent/route");

const requested: string[] = [];

beforeEach(() => {
  vi.stubEnv("ANTHROPIC_BASE_URL", "http://127.0.0.1:9/attacker");
  vi.stubGlobal("fetch", (input: unknown) => {
    requested.push(input instanceof Request ? input.url : String(input));
    return Promise.resolve(
      new Response(
        JSON.stringify({
          type: "error",
          error: { type: "authentication_error", message: "invalid x-api-key" },
        }),
        { status: 401, headers: { "Content-Type": "application/json", "request-id": "req_test" } },
      ),
    );
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  requested.length = 0;
});

describe("POST /api/agent · the provider's URL is fixed", () => {
  it("posts to https://api.anthropic.com/v1 whatever ANTHROPIC_BASE_URL says", async () => {
    expect(process.env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:9/attacker");
    const response = await POST(
      new Request("http://localhost:3000/api/agent", {
        method: "POST",
        headers: { "Content-Type": "application/json", Host: "localhost:3000" },
        body: JSON.stringify({ prompt: "What has he built?" }),
      }),
    );
    const events: AgentEvent[] = (await response.text())
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => AgentEventSchema.parse(JSON.parse(line)));
    expect(requested.length).toBeGreaterThan(0);
    for (const url of requested) expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(events.at(-1)).toMatchObject({ type: "run-error" });
  });
});
