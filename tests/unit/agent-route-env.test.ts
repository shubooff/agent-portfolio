import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentRefusalSchema } from "../../src/lib/schema";

// With the real environment module: each case stubs `process.env` and imports the route afresh,
// because the module parses the environment once. `fetch` is stubbed to fail, so a guard that let a
// case through could never reach a provider.

const fetches: string[] = [];

async function post(env: Record<string, string | undefined>): Promise<Response> {
  vi.resetModules();
  vi.stubGlobal("fetch", (input: unknown) => {
    fetches.push(String(input));
    return Promise.reject(new Error("no network in this suite"));
  });
  vi.stubEnv("CONTACT_TO", undefined);
  vi.stubEnv("ANTHROPIC_API_KEY", undefined);
  vi.stubEnv("VERCEL_ENV", undefined);
  vi.stubEnv("VERCEL", undefined);
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("LIVE_AGENT", undefined);
  vi.stubEnv("REDIS_URL", undefined);
  vi.stubEnv("LIVE_DAILY_TOKEN_BUDGET", undefined);
  vi.stubEnv("OVERRIDE_BOTID_SERVER_URL", undefined);
  vi.stubEnv("VERCEL_OIDC_TOKEN", undefined);
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const { POST } = await import("../../src/app/api/agent/route");
  return POST(
    new Request("http://localhost/api/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json", Host: "localhost:3000" },
      body: JSON.stringify({ prompt: "What has he built?" }),
    }),
  );
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fetches.length = 0;
});

// A dummy value, never a real key: nothing in this suite reaches a provider.
const KEY = "dummy-not-a-key";

describe("POST /api/agent without CONTACT_TO", () => {
  it.each([
    ["the switch off", { LIVE_AGENT: "off" }, /^Live mode is off\./],
    ["the switch unset, which is off", {}, /^Live mode is off\./],
    [
      "the switch on, on a preview deployment",
      { LIVE_AGENT: "on", VERCEL_ENV: "preview", NODE_ENV: "development" },
      /^Live mode is off\./,
    ],
    [
      "the switch on and no model key",
      { LIVE_AGENT: "on", NODE_ENV: "development" },
      /no model key/,
    ],
  ])("answers 503 live-off with %s", async (_name, env, message) => {
    const response = await post(env);
    expect(process.env.CONTACT_TO).toBeUndefined();
    expect(response.status).toBe(503);
    const refusal = AgentRefusalSchema.parse(await response.json());
    expect(refusal.error).toBe("live-off");
    expect(refusal.message).toMatch(message);
  });
});

describe("POST /api/agent · the deployed guard fails closed", () => {
  it.each([
    ["VERCEL=1 and no VERCEL_ENV", { VERCEL: "1", NODE_ENV: "development" }],
    [
      "VERCEL_ENV=development (vercel dev, or a pulled .env)",
      { VERCEL_ENV: "development", NODE_ENV: "development" },
    ],
    ["next start with neither VERCEL nor VERCEL_ENV set", { NODE_ENV: "production" }],
    ["a test runner, NODE_ENV=test", { NODE_ENV: "test" }],
    ["NODE_ENV unset", { NODE_ENV: undefined }],
  ])("answers 503 live-off with the switch on and a key, on %s", async (_name, env) => {
    const response = await post({ LIVE_AGENT: "on", ANTHROPIC_API_KEY: KEY, ...env });
    expect(response.status).toBe(503);
    const refusal = AgentRefusalSchema.parse(await response.json());
    expect(refusal.error).toBe("live-off");
    expect(refusal.message).toMatch(/^Live mode is off\./);
    expect(fetches).toEqual([]);
  });
});

// A deployment runs live only in production, with the switch on, the shared store's URL and the
// daily budget all set. Each missing piece keeps it at live-off.
describe("POST /api/agent · production stays live-off until every piece is set", () => {
  const PRODUCTION = { VERCEL: "1", VERCEL_ENV: "production", NODE_ENV: "production" };
  // A dummy URL on a reserved name: no case reaches the store (BotID refuses first).
  const STORE = { REDIS_URL: "rediss://default:dummy-store-password@limits.example.com:6380" };
  const LIVE = { ...PRODUCTION, LIVE_AGENT: "on", ANTHROPIC_API_KEY: KEY };

  it.each([
    ["as it is today: no switch, key, store or budget", PRODUCTION],
    [
      "the switch off and every other piece",
      { ...LIVE, ...STORE, LIVE_AGENT: "off", LIVE_DAILY_TOKEN_BUDGET: "50000" },
    ],
    ["the switch on and a key, nothing else", LIVE],
    ["the store and no budget", { ...LIVE, ...STORE }],
    ["the budget and no store", { ...LIVE, LIVE_DAILY_TOKEN_BUDGET: "50000" }],
    [
      "every piece, on a preview",
      { ...LIVE, ...STORE, LIVE_DAILY_TOKEN_BUDGET: "50000", VERCEL_ENV: "preview" },
    ],
  ])("answers 503 live-off on production with %s", async (_name, env) => {
    const response = await post(env);
    expect(response.status).toBe(503);
    const refusal = AgentRefusalSchema.parse(await response.json());
    expect(refusal.error).toBe("live-off");
    expect(refusal.message).toMatch(/^Live mode is off\./);
    expect(fetches).toEqual([]);
  });

  it("refuses a REDIS_URL that is not redis: or rediss: in the table, naming it and not its value", async () => {
    const errors: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });
    const response = await post({
      ...LIVE,
      LIVE_DAILY_TOKEN_BUDGET: "50000",
      REDIS_URL: "https://default:dummy-store-password@limits.example.com",
    });
    spy.mockRestore();
    expect(response.status).toBe(503);
    const refusal = AgentRefusalSchema.parse(await response.json());
    expect(refusal.error).toBe("live-off");
    expect(refusal.message).toBe("Live mode is off: the server could not take the request.");
    expect(errors.join("\n")).toContain("REDIS_URL");
    expect(errors.join("\n")).not.toContain("dummy-store-password");
    expect(fetches).toEqual([]);
  });

  it("lifts the guard with every piece, and BotID, which cannot run off Vercel, then refuses", async () => {
    // botid/server prints a misconfiguration warning when the challenge header is missing.
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await post({ ...LIVE, ...STORE, LIVE_DAILY_TOKEN_BUDGET: "50000" });
    quiet.mockRestore();
    expect(response.status).toBe(503);
    const refusal = AgentRefusalSchema.parse(await response.json());
    expect(refusal.error).toBe("live-off");
    expect(refusal.message).toMatch(/bot check could not run/);
    expect(fetches).toEqual([]);
  });
});

// An environment that does not parse makes the first read of `env` throw. The route answers that
// itself, so the response still carries `no-store` and `nosniff`, which Next.js's own 500 does not.
describe("POST /api/agent · a server environment that does not parse", () => {
  it.each([
    ["LIVE_AGENT that is neither on nor off", { LIVE_AGENT: "maybe" }],
    ["CONTACT_TO that is not an address", { LIVE_AGENT: "on", CONTACT_TO: "not-an-address" }],
  ])("answers 503 live-off with no-store and nosniff, given a %s", async (_name, env) => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await post(env);
    quiet.mockRestore();
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const refusal = AgentRefusalSchema.parse(await response.json());
    expect(refusal.error).toBe("live-off");
    expect(refusal.message).toMatch(/^Live mode is off: /);
    expect(fetches).toEqual([]);
  });
});

// The log names the fields that do not parse, and never a value. Any other error is logged by its
// name alone.
describe("POST /api/agent · what the log says when the request cannot be answered", () => {
  // Values that look like secrets and a visitor's text, none of which may reach the log.
  const SECRET = "sk-ant-api03-dummy-secret-value";
  const ADDRESS = "secret-mailbox-without-an-at";
  const BUDGET = "secret-budget-words";

  function logged(spy: { mock: { calls: unknown[][] } }): string {
    return spy.mock.calls.map((call) => call.map(String).join(" ")).join("\n");
  }

  it("names each field of the server table that does not parse, and none of their values", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await post({
      LIVE_AGENT: SECRET,
      CONTACT_TO: ADDRESS,
      LIVE_DAILY_TOKEN_BUDGET: BUDGET,
    });
    const log = logged(spy);
    spy.mockRestore();
    expect(response.status).toBe(503);
    expect(log).toContain("[api/agent]");
    for (const field of ["LIVE_AGENT", "CONTACT_TO", "LIVE_DAILY_TOKEN_BUDGET"]) {
      expect(log).toContain(field);
    }
    expect(log).toContain("EnvError");
    for (const value of [SECRET, ADDRESS, BUDGET, "sk-ant", "secret"]) {
      expect(log).not.toContain(value);
    }
  });

  it("logs anything else thrown before the response by the error's name alone", async () => {
    vi.doMock("../../src/env", async (original) => ({
      ...(await original<typeof import("../../src/env")>()),
      liveHost: () => {
        throw new TypeError(`a message holding ${SECRET} and a visitor's words`);
      },
    }));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await post({ LIVE_AGENT: "on", NODE_ENV: "development" });
      expect(response.status).toBe(503);
      const log = logged(spy);
      expect(log).toBe("[api/agent] the request could not be answered (TypeError)");
    } finally {
      spy.mockRestore();
      vi.doUnmock("../../src/env");
    }
  });
});
