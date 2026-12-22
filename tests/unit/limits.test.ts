import { beforeEach, describe, expect, it, vi } from "vitest";
import { liveHost, type ServerEnv } from "../../src/env";
import {
  createLimits,
  dayKey,
  epochKey,
  GIVE_BACK_SCRIPT,
  type LimitStore,
  memoryStore,
  PER_IP_MAX_RUNS,
  PER_IP_MAX_RUNS_PER_DAY,
  PER_IP_WINDOW_SEC,
  redisStore,
  RESERVE_SCRIPT,
  secondsToUtcMidnight,
  STORE_IDLE_MS,
  STORE_TIMEOUT_MS,
  type StoreConnector,
  utcDay,
} from "../../src/lib/agent/limits";
import { clientKey, ipv6Block } from "../../src/lib/agent/request-guard";
import {
  AgentEventSchema,
  AgentRefusalSchema,
  type AgentEvent,
  type AgentRefusal,
} from "../../src/lib/schema";
import { MockLanguageModelV4 } from "ai/test";
import { scriptedModel, textStep, usage } from "./helpers/mock-model";

// The shared limits of POST /api/agent, the deployed guard that lifts only with them, and BotID on
// the route. The store, BotID and the model are all fakes, so nothing reaches a network.

type Op = readonly [string, ...unknown[]];

const state = vi.hoisted(() => ({
  env: {} as Record<string, unknown>,
  // The fake store: counters, their expiry in seconds, every command sent, and a switch to fail.
  counters: new Map<string, number>(),
  ttls: new Map<string, number>(),
  // The day counters' epochs, by their own key.
  epochs: new Map<string, string>(),
  // Every script the store was asked to run, as sent.
  scripts: [] as string[],
  ops: [] as Op[],
  redisOptions: [] as unknown[],
  storeDown: false,
  // When set, a give-back to the day's counter never answers: a store that hangs on the settle.
  hangRefunds: false,
  bot: { calls: [] as unknown[], answer: null as unknown, throws: false },
  model: null as unknown,
  modelCalls: 0,
  // What the route handed `after()` (next/server is mocked): run by `runAfter()`, as Next.js runs
  // them once the response has finished.
  afterTasks: [] as (() => unknown)[],
  errors: [] as string[],
}));

vi.mock("next/server", () => ({
  after: (task: () => unknown) => {
    state.afterTasks.push(task);
  },
}));

vi.mock("../../src/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/env")>()),
  env: state.env,
}));

vi.mock("botid/server", () => ({
  checkBotId: (options: unknown) => {
    state.bot.calls.push(options);
    if (state.bot.throws) return Promise.reject(new Error("no OIDC token"));
    return Promise.resolve(state.bot.answer);
  },
}));

vi.mock("@ai-sdk/anthropic", () => ({
  createAnthropic: () => () => {
    state.modelCalls += 1;
    return state.model;
  },
}));

// What `nodeRedisConnector` uses of node-redis, and nothing more. `eval` does in JavaScript what
// the module's two Lua scripts do, told apart by their arguments (three for the reservation, two
// for a give-back). No Lua runs here: tests/unit/limits-redis.test.ts runs the scripts on a real
// store.
type SetOpts = { condition: string; expiration: { type: string; value: number } };
type EvalOpts = { keys: string[]; arguments: string[] };
vi.mock("redis", () => ({
  createClient: (options: unknown) => {
    state.redisOptions.push(options);
    let open = false;
    const client = {
      get isOpen() {
        return open;
      },
      on: () => client,
      connect: () => {
        open = true;
        return Promise.resolve(client);
      },
      destroy: () => {
        open = false;
      },
      eval: (script: string, opts: EvalOpts) => {
        state.scripts.push(script);
        if (state.storeDown) return Promise.reject(new Error("store down"));
        const [key = "", epochKey = ""] = opts.keys;
        if (opts.arguments.length === 3) {
          const [by = "0", ttl = "0", candidate = ""] = opts.arguments;
          state.ops.push(["reserve", key, Number(by)]);
          if (!state.counters.has(key)) {
            state.counters.set(key, 0);
            state.ttls.set(key, Number(ttl));
            state.epochs.set(epochKey, candidate);
          }
          const epoch = state.epochs.get(epochKey) ?? candidate;
          state.epochs.set(epochKey, epoch);
          const value = (state.counters.get(key) ?? 0) + Number(by);
          state.counters.set(key, value);
          return Promise.resolve([value, epoch]);
        }
        const [by = "0", epoch = ""] = opts.arguments;
        state.ops.push(["give-back", key, Number(by)]);
        if (state.hangRefunds) return new Promise<unknown>(() => {});
        const held = state.counters.get(key);
        if (state.epochs.get(epochKey) !== epoch || held === undefined) return Promise.resolve(0);
        const back = Math.min(Number(by), held);
        if (back <= 0) return Promise.resolve(0);
        state.counters.set(key, held - back);
        return Promise.resolve(back);
      },
      multi: () => {
        const queued: Op[] = [];
        const chain = {
          set: (key: string, value: number, opts: SetOpts) => {
            queued.push(["set", key, value, opts]);
            return chain;
          },
          incrBy: (key: string, by: number) => {
            queued.push(["incrby", key, by]);
            return chain;
          },
          ttl: (key: string) => {
            queued.push(["ttl", key]);
            return chain;
          },
          exec: () => {
            if (state.storeDown) return Promise.reject(new Error("store down"));
            const replies: unknown[] = [];
            for (const op of queued) {
              state.ops.push(op);
              const key = String(op[1]);
              if (op[0] === "set") {
                const opts = op[3] as SetOpts;
                if (opts.condition === "NX" && state.counters.has(key)) {
                  replies.push(null);
                } else {
                  state.counters.set(key, Number(op[2]));
                  state.ttls.set(key, opts.expiration.value);
                  replies.push("OK");
                }
              } else if (op[0] === "incrby") {
                const value = (state.counters.get(key) ?? 0) + Number(op[2]);
                state.counters.set(key, value);
                replies.push(value);
              } else {
                replies.push(state.ttls.get(key) ?? -2);
              }
            }
            return Promise.resolve(replies);
          },
        };
        return chain;
      },
    };
    return client;
  },
}));

// A dummy URL: nothing in this suite opens a socket.
const STORE_URL = "rediss://default:dummy-store-password@limits.example.com:6380";
const SITE = "agent.example.com";

// A Vercel production deployment with none of the live-mode variables.
const PRODUCTION_TODAY: Record<string, unknown> = {
  VERCEL: "1",
  VERCEL_ENV: "production",
  NODE_ENV: "production",
};

// Production with every piece the deployed guard asks for.
const PRODUCTION_LIVE: Record<string, unknown> = {
  ...PRODUCTION_TODAY,
  LIVE_AGENT: "on",
  ANTHROPIC_API_KEY: "dummy-not-a-key",
  REDIS_URL: STORE_URL,
  // One worst-case run (4 × 1,200): the first run is let through, and after it the day rests.
  LIVE_DAILY_TOKEN_BUDGET: 4800,
};

const LOCAL: Record<string, unknown> = {
  LIVE_AGENT: "on",
  ANTHROPIC_API_KEY: "dummy-not-a-key",
  NODE_ENV: "development",
};

function setEnv(values: Record<string, unknown>): void {
  for (const key of Object.keys(state.env)) Reflect.deleteProperty(state.env, key);
  Object.assign(state.env, { LIVE_AGENT: "off", CONTACT_SEND: "off" }, values);
}

// One run of the mocked model writes 60 output tokens.
function oneRun(): unknown {
  return scriptedModel([textStep(["He built things."], usage(300, 60))]);
}

beforeEach(() => {
  state.counters.clear();
  state.ttls.clear();
  state.epochs.clear();
  state.scripts.length = 0;
  state.ops.length = 0;
  state.redisOptions.length = 0;
  state.storeDown = false;
  state.hangRefunds = false;
  state.bot.calls.length = 0;
  state.bot.answer = { isHuman: true, isBot: false, isVerifiedBot: false };
  state.bot.throws = false;
  state.modelCalls = 0;
  state.model = oneRun();
  state.afterTasks.length = 0;
  state.errors.length = 0;
  setEnv(PRODUCTION_LIVE);
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    state.errors.push(args.map(String).join(" "));
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
});

/** Runs what the route scheduled with `after()`, as Next.js does once the response is finished. */
async function runAfter(): Promise<void> {
  const tasks = state.afterTasks.splice(0);
  for (const task of tasks) await task();
}

// The most one run can write, as config.model sets it: four steps of at most 1,200 output tokens.
const STEP_MAX = 1200;
const WORST = 4 * STEP_MAX;

// The route keeps one limiter per process, built on first use, so each case imports it afresh, with
// the environment that case set.
async function freshRoute(): Promise<(request: Request) => Promise<Response>> {
  vi.resetModules();
  return (await import("../../src/app/api/agent/route")).POST;
}

function deployedRequest(
  body: unknown = { prompt: "What has he built?" },
  headers: Record<string, string | null> = {},
): Request {
  const all: Record<string, string | null> = {
    "Content-Type": "application/json",
    Host: SITE,
    Origin: `https://${SITE}`,
    "Sec-Fetch-Site": "same-origin",
    "x-vercel-forwarded-for": "203.0.113.7",
    ...headers,
  };
  const sent: Record<string, string> = {};
  for (const [name, value] of Object.entries(all)) if (value !== null) sent[name] = value;
  return new Request(`https://${SITE}/api/agent`, {
    method: "POST",
    headers: sent,
    body: JSON.stringify(body),
  });
}

function localRequest(body: unknown = { prompt: "What has he built?" }): Request {
  return new Request("http://localhost:3000/api/agent", {
    method: "POST",
    headers: { "Content-Type": "application/json", Host: "localhost:3000" },
    body: JSON.stringify(body),
  });
}

async function refusal(response: Response): Promise<AgentRefusal> {
  expect(response.headers.get("Content-Type")).toMatch(/^application\/json/);
  return AgentRefusalSchema.parse(await response.json());
}

async function events(response: Response): Promise<AgentEvent[]> {
  expect(response.headers.get("Content-Type")).toMatch(/^application\/x-ndjson/);
  return (await response.text())
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => AgentEventSchema.parse(JSON.parse(line)));
}

const tokensKey = (): string => `agent-portfolio:limits:tokens:{${utcDay(Date.now())}}`;

function guardEnv(values: Record<string, unknown>): Parameters<typeof liveHost>[0] {
  return values as unknown as Pick<
    ServerEnv,
    "LIVE_AGENT" | "NODE_ENV" | "VERCEL" | "VERCEL_ENV" | "REDIS_URL" | "LIVE_DAILY_TOKEN_BUDGET"
  >;
}

describe("liveHost · the deployed guard is lifted only with the store and the budget", () => {
  it("is `deployed` on production with every piece", () => {
    expect(liveHost(guardEnv(PRODUCTION_LIVE))).toEqual({
      kind: "deployed",
      store: { url: STORE_URL },
      dailyTokenBudget: 4800,
    });
  });

  it.each([
    ["today's production: no switch, no store, no budget", PRODUCTION_TODAY, "switch-off"],
    ["the switch off", { ...PRODUCTION_LIVE, LIVE_AGENT: "off" }, "switch-off"],
    ["the switch unset", { ...PRODUCTION_LIVE, LIVE_AGENT: undefined }, "switch-off"],
    ["the switch on and nothing else", { ...PRODUCTION_TODAY, LIVE_AGENT: "on" }, "store-missing"],
    ["no store URL", { ...PRODUCTION_LIVE, REDIS_URL: undefined }, "store-missing"],
    [
      "a store URL that is not redis: or rediss:",
      { ...PRODUCTION_LIVE, REDIS_URL: "https://limits.example.com" },
      "store-not-redis",
    ],
    [
      "a store URL that does not parse",
      { ...PRODUCTION_LIVE, REDIS_URL: "redis" },
      "store-not-redis",
    ],
    [
      "no daily budget",
      { ...PRODUCTION_LIVE, LIVE_DAILY_TOKEN_BUDGET: undefined },
      "budget-missing",
    ],
    ["a preview", { ...PRODUCTION_LIVE, VERCEL_ENV: "preview" }, "not-local-or-production"],
    [
      "VERCEL_ENV=development (vercel dev)",
      { ...PRODUCTION_LIVE, VERCEL_ENV: "development" },
      "not-local-or-production",
    ],
    [
      "VERCEL without VERCEL_ENV",
      { ...PRODUCTION_LIVE, VERCEL_ENV: undefined },
      "not-local-or-production",
    ],
    [
      "VERCEL_ENV=production without VERCEL",
      { ...PRODUCTION_LIVE, VERCEL: undefined },
      "not-local-or-production",
    ],
    [
      "next start off Vercel, every variable set",
      { ...PRODUCTION_LIVE, VERCEL: undefined, VERCEL_ENV: undefined },
      "not-local-or-production",
    ],
    [
      "production with NODE_ENV=development",
      { ...PRODUCTION_LIVE, NODE_ENV: "development" },
      "not-local-or-production",
    ],
    [
      "a test runner",
      { ...PRODUCTION_LIVE, NODE_ENV: "test", VERCEL: undefined, VERCEL_ENV: undefined },
      "not-local-or-production",
    ],
  ])("is off with %s", (_name, values, reason) => {
    expect(liveHost(guardEnv(values))).toEqual({ kind: "off", reason });
  });

  it("is `local` under next dev, in memory without a store and with no cap without a budget", () => {
    expect(liveHost(guardEnv(LOCAL))).toEqual({
      kind: "local",
      store: null,
      dailyTokenBudget: null,
    });
    expect(
      liveHost(
        guardEnv({
          ...LOCAL,
          REDIS_URL: "redis://default:p@127.0.0.1:6379",
          LIVE_DAILY_TOKEN_BUDGET: 5,
        }),
      ),
    ).toEqual({
      kind: "local",
      store: { url: "redis://default:p@127.0.0.1:6379" },
      dailyTokenBudget: 5,
    });
  });

  it("never uses a store locally without a budget: production's key would be spent uncapped", () => {
    expect(liveHost(guardEnv({ ...LOCAL, REDIS_URL: STORE_URL }))).toEqual({
      kind: "local",
      store: null,
      dailyTokenBudget: null,
    });
  });

  it("refuses a store URL that is not Redis locally too, rather than falling back to memory", () => {
    expect(liveHost(guardEnv({ ...LOCAL, REDIS_URL: "https://limits.example.com" }))).toEqual({
      kind: "off",
      reason: "store-not-redis",
    });
  });
});

describe("POST /api/agent · the deployed guard before anything else", () => {
  it.each([
    ["today's production", PRODUCTION_TODAY],
    ["the switch on and nothing else", { ...PRODUCTION_TODAY, LIVE_AGENT: "on" }],
    ["no store URL", { ...PRODUCTION_LIVE, REDIS_URL: undefined }],
    ["no daily budget", { ...PRODUCTION_LIVE, LIVE_DAILY_TOKEN_BUDGET: undefined }],
    ["an https store URL", { ...PRODUCTION_LIVE, REDIS_URL: "https://limits.example.com" }],
    ["a preview with every piece", { ...PRODUCTION_LIVE, VERCEL_ENV: "preview" }],
  ])("answers 503 live-off with %s, and calls no bot check, store or model", async (_n, values) => {
    setEnv(values);
    const POST = await freshRoute();
    const response = await POST(deployedRequest());
    expect(response.status).toBe(503);
    expect((await refusal(response)).error).toBe("live-off");
    expect(state.bot.calls).toEqual([]);
    expect(state.redisOptions).toEqual([]);
    expect(state.ops).toEqual([]);
    expect(state.modelCalls).toBe(0);
  });
});

describe("POST /api/agent · BotID before any limit or model work", () => {
  it("asks BotID for a real check on a deployment", async () => {
    const POST = await freshRoute();
    const response = await POST(deployedRequest());
    expect(response.status).toBe(200);
    await response.text();
    expect(state.bot.calls).toEqual([{ developmentOptions: { isDevelopment: false } }]);
  });

  it.each([
    ["a bot", { isHuman: false, isBot: true }, 403, "bad-request"],
    ["an error body without isBot", { isHuman: true }, 503, "live-off"],
    ["no answer at all", undefined, 503, "live-off"],
  ])("refuses %s before the store and the model", async (_name, answer, status, error) => {
    state.bot.answer = answer;
    const POST = await freshRoute();
    const response = await POST(deployedRequest());
    expect(response.status).toBe(status);
    expect((await refusal(response)).error).toBe(error);
    expect(state.ops).toEqual([]);
    expect(state.modelCalls).toBe(0);
  });

  it("refuses a check that throws (off Vercel, no OIDC token) with 503", async () => {
    state.bot.throws = true;
    const POST = await freshRoute();
    const response = await POST(deployedRequest());
    expect(response.status).toBe(503);
    expect((await refusal(response)).message).toMatch(/bot check could not run/);
    expect(state.ops).toEqual([]);
    expect(state.modelCalls).toBe(0);
  });

  it("refuses while OVERRIDE_BOTID_SERVER_URL is set, without calling BotID", async () => {
    setEnv({ ...PRODUCTION_LIVE, OVERRIDE_BOTID_SERVER_URL: "https://elsewhere.example" });
    const POST = await freshRoute();
    const response = await POST(deployedRequest());
    expect(response.status).toBe(503);
    expect(state.bot.calls).toEqual([]);
    expect(state.ops).toEqual([]);
  });
});

describe("POST /api/agent · a deployment answers its own page only", () => {
  it.each([
    ["no Origin", { Origin: null }, "origin"],
    ["an http Origin", { Origin: `http://${SITE}` }, "origin"],
    ["another site's Origin", { Origin: "https://evil.example" }, "origin"],
    ["Sec-Fetch-Site none", { "Sec-Fetch-Site": "none" }, "sec-fetch-site"],
    ["Sec-Fetch-Site cross-site", { "Sec-Fetch-Site": "cross-site" }, "sec-fetch-site"],
    ["a Host with credentials", { Host: `user@${SITE}`, Origin: `https://user@${SITE}` }, "host"],
    ["text/plain", { "Content-Type": "text/plain" }, "content-type"],
  ])("refuses %s before the store and the model", async (_name, headers, field) => {
    const POST = await freshRoute();
    const response = await POST(deployedRequest(undefined, headers));
    expect((await refusal(response)).field).toBe(field);
    expect(state.ops).toEqual([]);
    expect(state.modelCalls).toBe(0);
  });

  it.each([
    ["no address", null],
    ["two addresses", "203.0.113.7, 198.51.100.1"],
    ["not an address", "unknown"],
    ["an IPv4-mapped IPv6 address", "::ffff:203.0.113.7"],
  ])("answers 503 live-off with %s from Vercel, before the store", async (_name, ip) => {
    const POST = await freshRoute();
    const response = await POST(deployedRequest(undefined, { "x-vercel-forwarded-for": ip }));
    expect(response.status).toBe(503);
    expect((await refusal(response)).error).toBe("live-off");
    expect(state.ops).toEqual([]);
    expect(state.modelCalls).toBe(0);
  });

  it("ignores the X-Forwarded-For and X-Real-IP a visitor sends: the key is Vercel's header", async () => {
    const POST = await freshRoute();
    for (let run = 0; run < PER_IP_MAX_RUNS; run += 1) {
      const response = await POST(
        deployedRequest(
          { prompt: "" },
          { "X-Forwarded-For": `198.51.100.${run}`, "X-Real-IP": `198.51.100.${run}` },
        ),
      );
      await response.text();
      await runAfter();
    }
    const response = await POST(
      deployedRequest({ prompt: "" }, { "X-Forwarded-For": "192.0.2.1" }),
    );
    expect(response.status).toBe(429);
  });
});

describe("POST /api/agent · the shared limits", () => {
  it("rests after a budget of one run: the second response is `resting`, against a mocked model", async () => {
    const POST = await freshRoute();

    const first = await POST(deployedRequest());
    expect(first.status).toBe(200);
    const run = await events(first);
    expect(run.at(-1)?.type).toBe("run-finish");
    // Reserved before the run at its worst case, settled to what it wrote once the response ended.
    expect(state.counters.get(tokensKey())).toBe(WORST);
    await runAfter();
    expect(state.counters.get(tokensKey())).toBe(60);

    state.model = oneRun();
    const second = await POST(
      deployedRequest(undefined, { "x-vercel-forwarded-for": "198.51.100.9" }),
    );
    expect(second.status).toBe(200);
    expect(await refusal(second)).toEqual({
      error: "resting",
      message: "Live mode is resting until tomorrow (UTC). The chips still play recorded runs.",
    });
    expect(state.modelCalls).toBe(1);
  });

  it("rests locally too, with the in-memory store, when a budget is set", async () => {
    setEnv({ ...LOCAL, LIVE_DAILY_TOKEN_BUDGET: WORST });
    const POST = await freshRoute();
    const first = await POST(localRequest());
    expect((await events(first)).at(-1)?.type).toBe("run-finish");
    await runAfter();
    state.model = oneRun();
    expect((await refusal(await POST(localRequest()))).error).toBe("resting");
    expect(state.modelCalls).toBe(1);
    expect(state.redisOptions).toEqual([]);
  });

  it("runs locally on the in-memory store, never the shared one, when the store is set without a budget", async () => {
    setEnv({ ...LOCAL, REDIS_URL: STORE_URL });
    const POST = await freshRoute();
    expect((await events(await POST(localRequest()))).at(-1)?.type).toBe("run-finish");
    expect(state.redisOptions).toEqual([]);
    expect(state.ops).toEqual([]);
  });

  it("answers 429 rate-limited with Retry-After past the per-IP limit, gate-refused runs included", async () => {
    const POST = await freshRoute();
    for (let run = 0; run < PER_IP_MAX_RUNS; run += 1) {
      // An empty prompt is a run the gate refuses: it reaches the limits and never the model.
      const response = await POST(deployedRequest({ prompt: "" }));
      expect(response.status).toBe(200);
      await response.text();
      // Next.js runs the settle once each response has finished.
      await runAfter();
    }
    const limited = await POST(deployedRequest());
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe(String(PER_IP_WINDOW_SEC));
    expect(limited.headers.get("Cache-Control")).toBe("no-store");
    expect((await refusal(limited)).error).toBe("rate-limited");
    expect(state.modelCalls).toBe(0);

    // Another address has its own allowance.
    const other = await POST(
      deployedRequest(undefined, { "x-vercel-forwarded-for": "2001:db8::1" }),
    );
    expect(other.status).toBe(200);
    await other.text();
    expect(state.modelCalls).toBe(1);
    // The refused request's reservation was undone at once; the gate-refused runs' were refunded.
    await runAfter();
    expect(state.counters.get(tokensKey())).toBe(60);
  });

  it("answers 429 until midnight UTC past the visitor's daily limit on a deployment", async () => {
    setEnv({ ...PRODUCTION_LIVE, LIVE_DAILY_TOKEN_BUDGET: 100_000 });
    const POST = await freshRoute();
    await (await POST(deployedRequest({ prompt: "" }))).text();
    const key = [...state.counters.keys()].find((name) => name.includes(":ip-day:")) ?? "";
    // The hashed address is kept until midnight UTC and no longer.
    expect(Math.abs((state.ttls.get(key) ?? 0) - secondsToUtcMidnight(Date.now()))).toBeLessThan(5);
    state.counters.set(key, PER_IP_MAX_RUNS_PER_DAY);
    const limited = await POST(deployedRequest());
    expect(limited.status).toBe(429);
    const wait = Number(limited.headers.get("Retry-After"));
    expect(Math.abs(wait - secondsToUtcMidnight(Date.now()))).toBeLessThan(5);
    expect(await refusal(limited)).toMatchObject({
      error: "rate-limited",
      message: "Too many live questions from here. Try again tomorrow (UTC).",
    });
    expect(state.modelCalls).toBe(0);
  });

  it("has no daily limit on a local server, where every request shares one key", async () => {
    setEnv(LOCAL);
    const POST = await freshRoute();
    let at = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => at);
    try {
      for (let run = 0; run < PER_IP_MAX_RUNS_PER_DAY + PER_IP_MAX_RUNS; run += 1) {
        if (run % PER_IP_MAX_RUNS === 0) at += (PER_IP_WINDOW_SEC + 1) * 1000;
        const response = await POST(localRequest({ prompt: "" }));
        expect(response.status, `run ${String(run + 1)}`).toBe(200);
        await response.text();
      }
    } finally {
      clock.mockRestore();
    }
  });

  it("never writes an address to the store in clear", async () => {
    const POST = await freshRoute();
    await (await POST(deployedRequest({ prompt: "" }))).text();
    const keys = state.ops.map((op) => String(op[1]));
    expect(keys.some((key) => key.includes("203.0.113.7"))).toBe(false);
    expect(keys.some((key) => /^agent-portfolio:limits:ip:[0-9a-f]{32}$/.test(key))).toBe(true);
  });

  it("answers 503 live-off when the store does not answer, and the model is never called", async () => {
    state.storeDown = true;
    const POST = await freshRoute();
    const response = await POST(deployedRequest());
    expect(response.status).toBe(503);
    expect((await refusal(response)).message).toMatch(/limits could not be checked/);
    expect(state.modelCalls).toBe(0);
  });

  it("counts a step whose output tokens are unknown as that step's maximum, not the whole run's", async () => {
    const unknown = usage(300, 0);
    unknown.outputTokens.total = undefined;
    state.model = scriptedModel([textStep(["He built things."], unknown)]);
    const POST = await freshRoute();
    const response = await POST(deployedRequest());
    const run = await events(response);
    const finish = run.at(-1);
    expect(finish?.type === "run-finish" ? finish.usage.outputTokens : "missing").toBeNull();
    await runAfter();
    expect(state.counters.get(tokensKey())).toBe(STEP_MAX);
  });

  it("ends the response without waiting for the store to record the run", async () => {
    state.hangRefunds = true;
    const POST = await freshRoute();
    const response = await POST(deployedRequest());
    const ended = await Promise.race([
      events(response).then((run) => run.at(-1)?.type),
      new Promise<string>((resolve) => setTimeout(() => resolve("still open"), 1_000)),
    ]);
    expect(ended).toBe("run-finish");
  });

  it("leaves the counter at zero when the store restarted between the run and its settle", async () => {
    const POST = await freshRoute();
    expect((await events(await POST(deployedRequest()))).at(-1)?.type).toBe("run-finish");
    expect(state.counters.get(tokensKey())).toBe(WORST);
    // The store comes back empty, as Redis with no persistence does.
    state.counters.clear();
    state.ttls.clear();
    state.epochs.clear();
    await runAfter();
    // The settle found no counter to give back to, and did not create one.
    expect(state.counters.get(tokensKey())).toBeUndefined();
    expect(state.errors).toEqual([]);
    // Both scripts went to the store as the module wrote them.
    expect(new Set(state.scripts)).toEqual(new Set([RESERVE_SCRIPT, GIVE_BACK_SCRIPT]));
  });

  it("refunds the whole reservation of a run the gate refused, which never called the model", async () => {
    const POST = await freshRoute();
    await (await POST(deployedRequest({ prompt: "" }))).text();
    await runAfter();
    expect(state.counters.get(tokensKey())).toBe(0);
    expect(state.modelCalls).toBe(0);
  });

  it("builds one store client from REDIS_URL, with no reconnect loop and no offline queue", async () => {
    const POST = await freshRoute();
    await (await POST(deployedRequest({ prompt: "" }))).text();
    await runAfter();
    await (
      await POST(deployedRequest({ prompt: "" }, { "x-vercel-forwarded-for": "198.51.100.2" }))
    ).text();
    await runAfter();
    // One client for the function instance, reused by the second request and by the settles.
    expect(state.redisOptions).toHaveLength(1);
    expect(state.redisOptions[0]).toEqual({
      url: STORE_URL,
      disableOfflineQueue: true,
      maintNotifications: "disabled",
      socket: { connectTimeout: STORE_TIMEOUT_MS, reconnectStrategy: false },
    });
  });
});

describe("POST /api/agent · reserve before the run, settle after it", () => {
  type ProviderPart = ReturnType<typeof textStep>[number];

  // A model whose one step writes its first text and then waits: for `release`, or for the run's
  // abort signal, which ends its stream with an error as a provider's cancelled fetch would.
  function heldModel(
    release: Promise<void>,
    outputTokens = 60,
    signals: AbortSignal[] = [],
  ): MockLanguageModelV4 {
    return new MockLanguageModelV4({
      doStream: ({ abortSignal }) => {
        if (abortSignal !== undefined) signals.push(abortSignal);
        const stream = new ReadableStream<ProviderPart>({
          async start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "text-start", id: "t1" });
            controller.enqueue({ type: "text-delta", id: "t1", delta: "He built" });
            const aborted = new Promise<"aborted">((resolve) => {
              if (abortSignal?.aborted === true) resolve("aborted");
              abortSignal?.addEventListener("abort", () => resolve("aborted"), { once: true });
            });
            const released = release.then(() => "released" as const);
            if ((await Promise.race([released, aborted])) === "aborted") {
              controller.error(new DOMException("The operation was aborted.", "AbortError"));
              return;
            }
            controller.enqueue({ type: "text-end", id: "t1" });
            controller.enqueue({
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage: usage(300, outputTokens),
            });
            controller.close();
          },
        });
        return Promise.resolve({ stream });
      },
    });
  }

  it("reserves the worst case before the model: a second run while the first is going rests", async () => {
    let release = (): void => {};
    state.model = heldModel(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const POST = await freshRoute();

    const first = await POST(deployedRequest());
    expect(first.status).toBe(200);
    expect(state.counters.get(tokensKey())).toBe(WORST);

    // The first run's reservation already holds the whole budget.
    const second = await POST(
      deployedRequest(undefined, { "x-vercel-forwarded-for": "198.51.100.9" }),
    );
    expect((await refusal(second)).error).toBe("resting");
    // The refused reservation was undone at once.
    expect(state.counters.get(tokensKey())).toBe(WORST);
    expect(state.modelCalls).toBe(1);

    release();
    expect((await events(first)).at(-1)?.type).toBe("run-finish");
    await runAfter();
    expect(state.counters.get(tokensKey())).toBe(60);
  });

  it("charges an aborted run one step's maximum, not the whole run's, and settles after the visitor left", async () => {
    state.model = heldModel(new Promise(() => {}));
    const POST = await freshRoute();
    const visitor = new AbortController();
    const response = await POST(new Request(deployedRequest(), { signal: visitor.signal }));
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    await reader?.read();

    // The visitor goes: the connection drops and the response is cancelled.
    visitor.abort();
    await reader?.cancel();

    // The settle was handed to `after()`, not to the stream, so it runs however the stream ended.
    expect(state.afterTasks).toHaveLength(1);
    await runAfter();
    expect(state.counters.get(tokensKey())).toBe(STEP_MAX);
  });

  it("aborts the model and charges one step when the reader cancels with the request's signal left alone", async () => {
    // Some platforms never abort `request.signal` when the visitor goes. The stream's own
    // `cancel()` stops the model, and the settle gives back all but one step's maximum.
    const signals: AbortSignal[] = [];
    state.model = heldModel(new Promise(() => {}), 60, signals);
    const POST = await freshRoute();
    const visitor = new AbortController();
    const response = await POST(new Request(deployedRequest(), { signal: visitor.signal }));
    const reader = response.body?.getReader();
    // Read until the model has written, so the model call is under way when the reader goes.
    const decoder = new TextDecoder();
    let text = "";
    while (reader !== undefined && !text.includes('"text-delta"')) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    expect(signals.map((signal) => signal.aborted)).toEqual([false]);

    await reader?.cancel();
    expect(visitor.signal.aborted).toBe(false);
    expect(signals.map((signal) => signal.aborted)).toEqual([true]);

    expect(state.afterTasks).toHaveLength(1);
    await runAfter();
    expect(state.counters.get(tokensKey())).toBe(STEP_MAX);
  });

  it("leaves the counter at the reservation until the response is finished, then settles it", async () => {
    const POST = await freshRoute();
    expect((await events(await POST(deployedRequest()))).at(-1)?.type).toBe("run-finish");
    expect(state.counters.get(tokensKey())).toBe(WORST);
    await runAfter();
    expect(state.counters.get(tokensKey())).toBe(60);
  });

  it("refuses with `resting` when the reservation would pass the budget, and undoes it", async () => {
    state.counters.set(tokensKey(), 100);
    state.ttls.set(tokensKey(), 3600);
    const POST = await freshRoute();
    expect((await refusal(await POST(deployedRequest()))).error).toBe("resting");
    expect(state.counters.get(tokensKey())).toBe(100);
    expect(state.modelCalls).toBe(0);
    expect(state.afterTasks).toEqual([]);
  });

  it("logs a refund the store refused without its values, and the settle never throws", async () => {
    const POST = await freshRoute();
    await events(await POST(deployedRequest()));
    state.storeDown = true;
    await expect(runAfter()).resolves.toBeUndefined();
    expect(state.counters.get(tokensKey())).toBe(WORST);
    expect(state.errors).toHaveLength(1);
    expect(state.errors[0]).toMatch(/usage could not be settled/);
    expect(state.errors[0]).not.toMatch(
      /store down|agent-portfolio|203\.0\.113\.7|limits\.example/,
    );
  });
});

describe("createLimits", () => {
  const DAY = Date.UTC(2026, 11, 5, 23, 59, 0);
  const dayKeyOf = (ms: number): string => `agent-portfolio:limits:tokens:{${utcDay(ms)}}`;

  function clocked(start: number): { now: () => number; advance: (ms: number) => void } {
    let at = start;
    return { now: () => at, advance: (ms) => (at += ms) };
  }

  // What a counter holds, read through `add` by zero (the store has no other read).
  async function counter(store: LimitStore, key: string): Promise<number> {
    return (await store.add(key, 0, 60)).value;
  }

  it("lets PER_IP_MAX_RUNS through in a window, refuses the next with the window's rest, then resets", async () => {
    const clock = clocked(DAY - 3_600_000);
    const limits = createLimits({
      store: memoryStore(clock.now),
      dailyTokenBudget: null,
      worstCaseRunTokens: WORST,
      runsPerIpPerDay: null,
      now: clock.now,
    });
    for (let run = 0; run < PER_IP_MAX_RUNS; run += 1) {
      expect((await limits.checkLimits({ ip: "203.0.113.7" })).ok).toBe(true);
    }
    clock.advance(100_000);
    expect(await limits.checkLimits({ ip: "203.0.113.7" })).toEqual({
      ok: false,
      reason: "per-ip",
      retryAfterSec: PER_IP_WINDOW_SEC - 100,
    });
    expect((await limits.checkLimits({ ip: "198.51.100.1" })).ok).toBe(true);
    clock.advance(PER_IP_WINDOW_SEC * 1000);
    expect((await limits.checkLimits({ ip: "203.0.113.7" })).ok).toBe(true);
  });

  it("reserves the worst case, rests when the next reservation would pass the budget, and spends no per-IP allowance resting", async () => {
    const clock = clocked(DAY);
    const store = memoryStore(clock.now);
    const limits = createLimits({
      store,
      dailyTokenBudget: WORST + 100,
      worstCaseRunTokens: WORST,
      runsPerIpPerDay: null,
      now: clock.now,
    });
    const first = await limits.checkLimits({ ip: "a" });
    expect(first).toEqual({
      ok: true,
      reservation: { key: dayKeyOf(DAY), tokens: WORST, epoch: expect.any(String) },
    });
    expect(await counter(store, dayKeyOf(DAY))).toBe(WORST);
    for (let tries = 0; tries < PER_IP_MAX_RUNS + 2; tries += 1) {
      expect(await limits.checkLimits({ ip: "a" })).toEqual({
        ok: false,
        reason: "daily-budget",
        retryAfterSec: 60,
      });
    }
    // Every refused reservation was undone.
    expect(await counter(store, dayKeyOf(DAY))).toBe(WORST);
    if (first.ok) await limits.settle(first.reservation, 100);
    expect(await counter(store, dayKeyOf(DAY))).toBe(100);
    expect((await limits.checkLimits({ ip: "a" })).ok).toBe(true);
    // The next UTC day is a new counter.
    clock.advance(60_000);
    expect(await limits.checkLimits({ ip: "a" })).toMatchObject({
      ok: true,
    });
  });

  it("never lets reservations made together pass the budget", async () => {
    const store = memoryStore();
    const limits = createLimits({
      store,
      dailyTokenBudget: 2 * WORST,
      worstCaseRunTokens: WORST,
      runsPerIpPerDay: null,
    });
    const verdicts = await Promise.all(
      ["a", "b", "c", "d", "e"].map((ip) => limits.checkLimits({ ip })),
    );
    expect(verdicts.filter((verdict) => verdict.ok)).toHaveLength(2);
    expect(await counter(store, dayKeyOf(Date.now()))).toBe(2 * WORST);
  });

  it("refunds the reservation of a request the per-IP limit refuses", async () => {
    const store = memoryStore();
    const limits = createLimits({
      store,
      dailyTokenBudget: 100 * WORST,
      worstCaseRunTokens: WORST,
      runsPerIpPerDay: null,
    });
    for (let run = 0; run < PER_IP_MAX_RUNS; run += 1) await limits.checkLimits({ ip: "a" });
    expect((await limits.checkLimits({ ip: "a" })).ok).toBe(false);
    expect(await counter(store, dayKeyOf(Date.now()))).toBe(PER_IP_MAX_RUNS * WORST);
  });

  it("refunds the reservation when the per-IP count cannot be made, and fails", async () => {
    const counters = memoryStore();
    const store: LimitStore = {
      ...counters,
      add: (key, by, ttl) =>
        key.includes(":ip:") ? Promise.reject(new Error("down")) : counters.add(key, by, ttl),
    };
    const limits = createLimits({
      store,
      dailyTokenBudget: WORST,
      worstCaseRunTokens: WORST,
      runsPerIpPerDay: null,
    });
    await expect(limits.checkLimits({ ip: "a" })).rejects.toThrow("down");
    expect(await counter(counters, dayKeyOf(Date.now()))).toBe(0);
  });

  it("stops one visitor for the day, gives the reservation back, and lets others and tomorrow through", async () => {
    let at = Date.UTC(2026, 0, 31, 12);
    const store = memoryStore(() => at);
    const limits = createLimits({
      store,
      dailyTokenBudget: 100 * WORST,
      worstCaseRunTokens: WORST,
      runsPerIpPerDay: 2,
      now: () => at,
    });
    expect((await limits.checkLimits({ ip: "a" })).ok).toBe(true);
    expect((await limits.checkLimits({ ip: "a" })).ok).toBe(true);
    expect(await limits.checkLimits({ ip: "a" })).toEqual({
      ok: false,
      reason: "per-ip-day",
      retryAfterSec: 12 * 3600,
    });
    expect(await counter(store, dayKeyOf(at))).toBe(2 * WORST);
    expect((await limits.checkLimits({ ip: "b" })).ok).toBe(true);
    at += 12 * 3_600_000;
    expect((await limits.checkLimits({ ip: "a" })).ok).toBe(true);
  });

  it("does not count a run the short window refused against the visitor's day", async () => {
    let at = Date.UTC(2026, 0, 31, 12);
    const limits = createLimits({
      store: memoryStore(() => at),
      dailyTokenBudget: null,
      worstCaseRunTokens: WORST,
      runsPerIpPerDay: PER_IP_MAX_RUNS + 1,
      now: () => at,
    });
    for (let run = 0; run < PER_IP_MAX_RUNS; run += 1) await limits.checkLimits({ ip: "a" });
    for (let extra = 0; extra < 5; extra += 1) {
      expect(await limits.checkLimits({ ip: "a" })).toMatchObject({ reason: "per-ip" });
    }
    at += (PER_IP_WINDOW_SEC + 1) * 1000;
    expect((await limits.checkLimits({ ip: "a" })).ok).toBe(true);
    expect(await limits.checkLimits({ ip: "a" })).toMatchObject({ reason: "per-ip-day" });
  });

  it("answers with the day's wait when both limits refuse, whichever filled first", async () => {
    let at = Date.UTC(2026, 0, 31, 12);
    const limits = createLimits({
      store: memoryStore(() => at),
      dailyTokenBudget: null,
      worstCaseRunTokens: WORST,
      runsPerIpPerDay: PER_IP_MAX_RUNS_PER_DAY,
      now: () => at,
    });
    const ask = () => limits.checkLimits({ ip: "a" });
    const first = PER_IP_MAX_RUNS_PER_DAY - PER_IP_MAX_RUNS;
    for (let run = 0; run < first; run += 1) expect((await ask()).ok).toBe(true);
    at += (PER_IP_WINDOW_SEC + 1) * 1000;
    for (let run = 0; run < PER_IP_MAX_RUNS; run += 1) expect((await ask()).ok).toBe(true);
    // The window and the day filled with the same run.
    expect(await ask()).toMatchObject({ reason: "per-ip-day" });
    // Refused runs then fill the next window, and the answer stays the day's.
    at += (PER_IP_WINDOW_SEC + 1) * 1000;
    for (let extra = 0; extra < PER_IP_MAX_RUNS + 2; extra += 1) {
      expect(await ask()).toEqual({
        ok: false,
        reason: "per-ip-day",
        retryAfterSec: secondsToUtcMidnight(at),
      });
    }
  });

  it("gives the reservation back when the store fails on the visitor's day", async () => {
    const store = memoryStore();
    const limits = createLimits({
      store: {
        ...store,
        add: (key, by, ttl) =>
          key.includes(":ip-day:") ? Promise.reject(new Error("down")) : store.add(key, by, ttl),
      },
      dailyTokenBudget: 10 * WORST,
      worstCaseRunTokens: WORST,
      runsPerIpPerDay: PER_IP_MAX_RUNS_PER_DAY,
    });
    await expect(limits.checkLimits({ ip: "a" })).rejects.toThrow("down");
    expect(await counter(store, dayKeyOf(Date.now()))).toBe(0);
  });

  it("leaves budget for others at the suggested 100,000 tokens, whatever one visitor's runs write", () => {
    expect(PER_IP_MAX_RUNS_PER_DAY * WORST).toBeLessThan(100_000);
  });

  it("reserves nothing without a budget (local development only)", async () => {
    const store = memoryStore();
    const limits = createLimits({
      store,
      dailyTokenBudget: null,
      worstCaseRunTokens: WORST,
      runsPerIpPerDay: null,
    });
    const verdict = await limits.checkLimits({ ip: "a" });
    expect(verdict).toEqual({
      ok: true,
      reservation: { key: null, tokens: 0, epoch: null },
    });
    if (verdict.ok) await limits.settle(verdict.reservation, 60);
    expect(await counter(store, dayKeyOf(Date.now()))).toBe(0);
  });

  it.each([
    ["nothing", 0, 0],
    ["a fraction", 12.2, 13],
    ["more than was reserved", WORST + 1, WORST],
    ["NaN", Number.NaN, WORST],
    ["a negative count", -5, WORST],
    ["an infinite count", Number.POSITIVE_INFINITY, WORST],
  ])("settles a run that spent %s at %s", async (_name, spent, charged) => {
    const clock = clocked(DAY);
    const store = memoryStore(clock.now);
    const limits = createLimits({
      store,
      dailyTokenBudget: 10 * WORST,
      worstCaseRunTokens: WORST,
      runsPerIpPerDay: null,
      now: clock.now,
    });
    const verdict = await limits.checkLimits({ ip: "a" });
    // Settled on the reservation's own day, even when the clock has passed midnight since.
    clock.advance(3_600_000);
    if (verdict.ok) await limits.settle(verdict.reservation, spent);
    expect(await counter(store, dayKeyOf(DAY))).toBe(charged);
  });

  it("propagates a store error, so the route can refuse", async () => {
    const limits = createLimits({
      store: {
        add: () => Promise.reject(new Error("down")),
        reserve: () => Promise.reject(new Error("down")),
        giveBack: () => Promise.reject(new Error("down")),
      },
      dailyTokenBudget: 10,
      worstCaseRunTokens: WORST,
      runsPerIpPerDay: null,
    });
    await expect(limits.checkLimits({ ip: "a" })).rejects.toThrow("down");
  });

  it("counts seconds to the next UTC midnight", () => {
    expect(secondsToUtcMidnight(Date.UTC(2026, 11, 5, 0, 0, 0))).toBe(86_400);
    expect(secondsToUtcMidnight(Date.UTC(2026, 11, 5, 23, 59, 59, 500))).toBe(1);
    expect(utcDay(Date.UTC(2026, 11, 31, 23, 0, 0))).toBe("2026-12-31");
  });
});

describe("redisStore against the fake node-redis client", () => {
  it("creates a counter with its expiry once, adds to it atomically, and takes from it", async () => {
    const store = redisStore({ url: STORE_URL });
    expect(await store.add("k", 1, 600)).toEqual({ value: 1, ttlSec: 600 });
    expect(await store.add("k", 4, 999)).toEqual({ value: 5, ttlSec: 600 });
    expect(await store.add("k", -3, 999)).toEqual({ value: 2, ttlSec: 600 });
    // SET k 0 NX EX 600, INCRBY k 1, TTL k: one MULTI.
    expect(state.ops.slice(0, 3)).toEqual([
      ["set", "k", 0, { condition: "NX", expiration: { type: "EX", value: 600 } }],
      ["incrby", "k", 1],
      ["ttl", "k"],
    ]);
    expect(state.redisOptions).toHaveLength(1);
  });
});

// The store adapter with a fake connection in place of node-redis: what it does when the store is
// slow, down, drops the connection or answers something else. Short deadlines, real timers.
describe("redisStore · one connection, fail closed", () => {
  type Fake = {
    open: boolean;
    destroyed: boolean;
    connect: () => Promise<void>;
    addMulti: (key: string, by: number, ttlSec: number) => Promise<unknown>;
    evalScript: (
      script: string,
      keys: readonly string[],
      args: readonly string[],
    ) => Promise<unknown>;
    onError: (cause: unknown) => void;
  };

  const DEADLINE_MS = 40;
  const never = <T>(): Promise<T> => new Promise<T>(() => {});

  // A connector whose every connection answers what `behave` gives it, and a record of them all.
  function fakeConnector(behave: (fake: Fake, index: number) => void = () => {}): {
    readonly connector: StoreConnector;
    readonly made: Fake[];
    readonly calls: [string, number, number][];
    readonly scripts: [string, readonly string[], readonly string[]][];
    readonly urls: string[];
  } {
    const made: Fake[] = [];
    const calls: [string, number, number][] = [];
    const scripts: [string, readonly string[], readonly string[]][] = [];
    const urls: string[] = [];
    const connector: StoreConnector = (url, onError) => {
      urls.push(url);
      const fake: Fake = {
        open: true,
        destroyed: false,
        connect: () => Promise.resolve(),
        addMulti: (key, by, ttlSec) => {
          calls.push([key, by, ttlSec]);
          return Promise.resolve(["OK", by, ttlSec]);
        },
        // A reservation answers its own tokens and the candidate; a give-back, all it was asked.
        evalScript: (script, keys, args) => {
          scripts.push([script, keys, args]);
          return Promise.resolve(
            script === RESERVE_SCRIPT ? [Number(args[0]), args[2]] : Number(args[0]),
          );
        },
        onError,
      };
      behave(fake, made.length);
      made.push(fake);
      return {
        isOpen: () => fake.open,
        connect: () => fake.connect(),
        addMulti: (key, by, ttlSec) => fake.addMulti(key, by, ttlSec),
        evalScript: (script, keys, args) => fake.evalScript(script, keys, args),
        destroy: () => {
          fake.open = false;
          fake.destroyed = true;
        },
      };
    };
    return { connector, made, calls, scripts, urls };
  }

  it("opens one connection on first use and reuses it for every later command", async () => {
    const fake = fakeConnector();
    const store = redisStore({ url: STORE_URL }, fake.connector, DEADLINE_MS);
    expect(fake.made).toHaveLength(0);
    await store.add("a", 1, 600);
    await Promise.all([store.add("b", 2, 600), store.add("c", 3, 600)]);
    expect(fake.made).toHaveLength(1);
    expect(fake.urls).toEqual([STORE_URL]);
  });

  it("sends the limits' keys and expiries: the hashed address for 600 s, the UTC day for two days", async () => {
    const fake = fakeConnector();
    const limits = createLimits({
      store: redisStore({ url: STORE_URL }, fake.connector, DEADLINE_MS),
      dailyTokenBudget: 50_000,
      worstCaseRunTokens: WORST,
      runsPerIpPerDay: null,
      now: () => Date.UTC(2026, 11, 20, 12, 0, 0),
      newEpoch: () => "epoch-1",
    });
    const verdict = await limits.checkLimits({ ip: "203.0.113.7" });
    expect(verdict.ok).toBe(true);
    const day = "agent-portfolio:limits:tokens:{2026-12-20}";
    // The day's reservation is the one script, with the counter and its epoch's key.
    expect(fake.scripts).toEqual([
      [RESERVE_SCRIPT, [day, `${day}:epoch`], [String(WORST), String(2 * 86_400), "epoch-1"]],
    ]);
    expect(fake.calls).toEqual([
      [expect.stringMatching(/^agent-portfolio:limits:ip:[0-9a-f]{32}$/), 1, PER_IP_WINDOW_SEC],
    ]);
    // The settle gives back with the other script, naming the reservation's epoch.
    if (verdict.ok) await limits.settle(verdict.reservation, 60);
    expect(fake.scripts.at(-1)).toEqual([
      GIVE_BACK_SCRIPT,
      [day, `${day}:epoch`],
      [String(WORST - 60), "epoch-1"],
    ]);
  });

  it("replaces a connection that closed (a dropped socket) on the next command", async () => {
    const fake = fakeConnector();
    const store = redisStore({ url: STORE_URL }, fake.connector, DEADLINE_MS);
    await store.add("a", 1, 600);
    const first = fake.made[0];
    if (first === undefined) throw new Error("no connection");
    first.open = false;
    first.onError(new Error("Socket closed unexpectedly"));
    expect(await store.add("a", 1, 600)).toEqual({ value: 1, ttlSec: 600 });
    expect(fake.made).toHaveLength(2);
    expect(first.destroyed).toBe(true);
  });

  it("rejects when the connect fails, and tries a new connection on the next command", async () => {
    const fake = fakeConnector((conn, index) => {
      if (index === 0) conn.connect = () => Promise.reject(new Error("ECONNREFUSED"));
    });
    const store = redisStore({ url: STORE_URL }, fake.connector, DEADLINE_MS);
    await expect(store.add("a", 1, 600)).rejects.toThrow("ECONNREFUSED");
    expect(fake.made[0]?.destroyed).toBe(true);
    expect(await store.add("a", 1, 600)).toEqual({ value: 1, ttlSec: 600 });
    expect(fake.made).toHaveLength(2);
  });

  it("rejects within the deadline when the connect hangs, and destroys that connection", async () => {
    const fake = fakeConnector((conn, index) => {
      if (index === 0) conn.connect = never;
    });
    const store = redisStore({ url: STORE_URL }, fake.connector, DEADLINE_MS);
    const started = Date.now();
    await expect(store.add("a", 1, 600)).rejects.toMatchObject({ name: "StoreTimeoutError" });
    expect(Date.now() - started).toBeLessThan(DEADLINE_MS + 200);
    expect(fake.made[0]?.destroyed).toBe(true);
    expect(await store.add("a", 1, 600)).toEqual({ value: 1, ttlSec: 600 });
    expect(fake.made).toHaveLength(2);
  });

  it("rejects within the deadline when a command hangs, and the next command gets a new connection", async () => {
    const fake = fakeConnector((conn, index) => {
      if (index === 0) conn.addMulti = never;
    });
    const store = redisStore({ url: STORE_URL }, fake.connector, DEADLINE_MS);
    await expect(store.add("a", 1, 600)).rejects.toMatchObject({ name: "StoreTimeoutError" });
    expect(fake.made[0]?.destroyed).toBe(true);
    expect(await store.add("a", 1, 600)).toEqual({ value: 1, ttlSec: 600 });
  });

  it.each([
    ["a command that fails", () => Promise.reject(new Error("READONLY"))],
    ["a reply of another shape", () => Promise.resolve(["OK", "1", 600])],
    ["a reply that is not a MULTI's", () => Promise.resolve(null)],
  ])("rejects %s, so the route answers live-off", async (_name, reply) => {
    const fake = fakeConnector((conn) => {
      conn.addMulti = reply;
    });
    const store = redisStore({ url: STORE_URL }, fake.connector, DEADLINE_MS);
    await expect(store.add("a", 1, 600)).rejects.toThrow();
  });

  it.each([
    ["a reservation's reply of another shape", "reserve", ["4800", "epoch-1"]],
    ["a reservation's reply without an epoch", "reserve", [4800, ""]],
    ["a give-back's reply that is negative", "give-back", -1],
    ["a give-back's reply that is not a number", "give-back", "4800"],
  ])("rejects %s", async (_name, which, reply) => {
    const fake = fakeConnector((conn) => {
      conn.evalScript = () => Promise.resolve(reply);
    });
    const store = redisStore({ url: STORE_URL }, fake.connector, DEADLINE_MS);
    const call =
      which === "reserve" ? store.reserve("d", WORST, 600, "epoch-1") : store.giveBack("d", 1, "e");
    await expect(call).rejects.toThrow();
  });

  it("rejects within the deadline when a script hangs, and destroys that connection", async () => {
    const fake = fakeConnector((conn, index) => {
      if (index === 0) conn.evalScript = never;
    });
    const store = redisStore({ url: STORE_URL }, fake.connector, DEADLINE_MS);
    await expect(store.giveBack("d", 1, "e")).rejects.toMatchObject({ name: "StoreTimeoutError" });
    expect(fake.made[0]?.destroyed).toBe(true);
    expect(await store.giveBack("d", 1, "e")).toBe(1);
    expect(fake.made).toHaveLength(2);
  });

  it("refuses the run when the store fails: checkLimits rejects and nothing is let through", async () => {
    const fake = fakeConnector((conn) => {
      conn.connect = () => Promise.reject(new Error("ETIMEDOUT"));
    });
    const limits = createLimits({
      store: redisStore({ url: STORE_URL }, fake.connector, DEADLINE_MS),
      dailyTokenBudget: 50_000,
      worstCaseRunTokens: WORST,
      runsPerIpPerDay: null,
    });
    await expect(limits.checkLimits({ ip: "203.0.113.7" })).rejects.toThrow("ETIMEDOUT");
  });

  // A socket dropped while the platform had the function frozen can still read open on thaw, and
  // the next command would wait out the whole deadline. A connection idle for longer than
  // STORE_IDLE_MS is closed and a fresh one opened first.
  describe("a connection idle past STORE_IDLE_MS", () => {
    function clock(): { readonly now: () => number; at: number } {
      const state = { at: 0, now: () => state.at };
      return state;
    }

    it("is closed, and the command runs on a fresh one, though the old socket still reads open", async () => {
      const time = clock();
      const fake = fakeConnector();
      const store = redisStore({ url: STORE_URL }, fake.connector, DEADLINE_MS, time.now);
      await store.add("a", 1, 600);
      const first = fake.made[0];
      if (first === undefined) throw new Error("no connection");
      // The thawed socket: open as far as the client knows, and never answering.
      first.addMulti = never;
      time.at = STORE_IDLE_MS + 1;
      expect(await store.add("a", 1, 600)).toEqual({ value: 1, ttlSec: 600 });
      expect(fake.made).toHaveLength(2);
      expect(first.destroyed).toBe(true);
    });

    it("is reused up to the threshold itself", async () => {
      const time = clock();
      const fake = fakeConnector();
      const store = redisStore({ url: STORE_URL }, fake.connector, DEADLINE_MS, time.now);
      await store.add("a", 1, 600);
      time.at = STORE_IDLE_MS;
      await store.add("b", 1, 600);
      expect(fake.made).toHaveLength(1);
    });

    it("is measured from the last command's end, not its start", async () => {
      const time = clock();
      const fake = fakeConnector((conn) => {
        const answer = conn.addMulti;
        // A command that takes most of the threshold to answer.
        conn.addMulti = (key, by, ttlSec) => {
          time.at += STORE_IDLE_MS - 1;
          return answer(key, by, ttlSec);
        };
      });
      const store = redisStore({ url: STORE_URL }, fake.connector, DEADLINE_MS, time.now);
      await store.add("a", 1, 600);
      time.at += STORE_IDLE_MS - 1;
      await store.add("b", 1, 600);
      expect(fake.made).toHaveLength(1);
    });

    it("never closes a connection a command is still waiting on", async () => {
      const time = clock();
      let release: (() => void) | undefined;
      const fake = fakeConnector((conn) => {
        const answer = conn.addMulti;
        conn.addMulti = async (key, by, ttlSec) => {
          if (key === "slow") await new Promise<void>((resolve) => (release = resolve));
          return answer(key, by, ttlSec);
        };
      });
      const store = redisStore({ url: STORE_URL }, fake.connector, 10 * STORE_IDLE_MS, time.now);
      await store.add("a", 1, 600);
      const slow = store.add("slow", 1, 600);
      time.at = 2 * STORE_IDLE_MS;
      await store.add("b", 1, 600);
      release?.();
      await expect(slow).resolves.toEqual({ value: 1, ttlSec: 600 });
      expect(fake.made).toHaveLength(1);
      expect(fake.made[0]?.destroyed).toBe(false);
    });
  });

  it("logs a connection's errors by their name only, and never throws them", async () => {
    const fake = fakeConnector();
    const store = redisStore({ url: STORE_URL }, fake.connector, DEADLINE_MS);
    await store.add("a", 1, 600);
    const error = new Error(`connect to ${STORE_URL} failed`);
    error.name = "ConnectionTimeoutError";
    expect(() => fake.made[0]?.onError(error)).not.toThrow();
    expect(state.errors.join("\n")).toContain("ConnectionTimeoutError");
    expect(state.errors.join("\n")).not.toContain("dummy-store-password");
  });
});

// A store with no persistence can restart, or lose the day's key, while runs hold reservations.
// Giving back must then never take the counter below zero, or take off what later runs reserved:
// either would grow the day's budget.
describe("the day's counter across a store restart", () => {
  const AT = Date.UTC(2026, 11, 21, 12, 0, 0);
  const DAY_KEY = `agent-portfolio:limits:tokens:{${utcDay(AT)}}`;

  // A store in this process that a test can restart: every counter, epoch and expiry gone at once,
  // as a Redis with no persistence comes back.
  function restartable(): { readonly store: LimitStore; readonly restart: () => void } {
    let inner = memoryStore();
    return {
      store: {
        add: (key, by, ttl) => inner.add(key, by, ttl),
        reserve: (key, by, ttl, candidate) => inner.reserve(key, by, ttl, candidate),
        giveBack: (key, by, epoch) => inner.giveBack(key, by, epoch),
      },
      restart: () => {
        inner = memoryStore();
      },
    };
  }

  // A fake Redis behind the fake connector. It runs the per-IP MULTI, and does in JavaScript what
  // the two Lua scripts do, told apart by identity.
  function fakeServer(): {
    readonly connector: StoreConnector;
    readonly values: Map<string, string>;
    readonly restart: () => void;
  } {
    const values = new Map<string, string>();
    const connector: StoreConnector = () => ({
      isOpen: () => true,
      connect: () => Promise.resolve(),
      destroy: () => {},
      addMulti: (key, by) => {
        const created = !values.has(key);
        const value = Number(values.get(key) ?? "0") + by;
        values.set(key, String(value));
        return Promise.resolve([created ? "OK" : null, value, 600]);
      },
      evalScript: (script, keys, args) => {
        const [key = "", epochOf = ""] = keys;
        if (script === RESERVE_SCRIPT) {
          const [by = "0", , candidate = ""] = args;
          if (!values.has(key)) {
            values.set(key, "0");
            values.set(epochOf, candidate);
          }
          if (!values.has(epochOf)) values.set(epochOf, candidate);
          const value = Number(values.get(key)) + Number(by);
          values.set(key, String(value));
          return Promise.resolve([value, values.get(epochOf)]);
        }
        if (script === GIVE_BACK_SCRIPT) {
          const [by = "0", epoch = ""] = args;
          const held = values.get(key);
          if (values.get(epochOf) !== epoch || held === undefined) return Promise.resolve(0);
          const back = Math.min(Number(by), Number(held));
          if (back <= 0) return Promise.resolve(0);
          values.set(key, String(Number(held) - back));
          return Promise.resolve(back);
        }
        return Promise.reject(new Error("NOSCRIPT"));
      },
    });
    return { connector, values, restart: () => values.clear() };
  }

  let epochs = 0;
  function limitsOver(store: LimitStore): ReturnType<typeof createLimits> {
    return createLimits({
      store,
      dailyTokenBudget: 10 * WORST,
      worstCaseRunTokens: WORST,
      runsPerIpPerDay: null,
      now: () => AT,
      newEpoch: () => `epoch-${String((epochs += 1))}`,
    });
  }

  async function reserved(limits: ReturnType<typeof createLimits>, ip: string) {
    const verdict = await limits.checkLimits({ ip });
    if (!verdict.ok) throw new Error("refused");
    return verdict.reservation;
  }

  describe.each([
    ["the in-memory store", () => restartable()],
    [
      "redisStore over the fake connector",
      () => {
        const server = fakeServer();
        return {
          store: redisStore({ url: STORE_URL }, server.connector, 1_000),
          restart: server.restart,
        };
      },
    ],
  ])("%s", (_name, make) => {
    async function counter(store: LimitStore): Promise<number> {
      return (await store.add(DAY_KEY, 0, 60)).value;
    }

    it("never takes the counter below zero: a run reserved before the restart settles to nothing", async () => {
      const { store, restart } = make();
      const limits = limitsOver(store);
      const run = await reserved(limits, "a");
      restart();
      // Settle with nothing spent, after the counter was lost.
      await limits.settle(run, 0);
      expect(await counter(store)).toBe(0);
    });

    it("gives nothing back to a counter made after the restart: later reservations stay whole", async () => {
      const { store, restart } = make();
      const limits = limitsOver(store);
      const before = await reserved(limits, "a");
      restart();
      const after = await reserved(limits, "b");
      expect(after.epoch).not.toBe(before.epoch);
      expect(await counter(store)).toBe(WORST);
      // Taking this off the new run's reservation would let two runs through on one's worth.
      await limits.settle(before, 0);
      expect(await counter(store)).toBe(WORST);
      await limits.settle(after, 60);
      expect(await counter(store)).toBe(60);
    });

    it("still settles every run of an unbroken day to what it spent", async () => {
      const { store } = make();
      const limits = limitsOver(store);
      const one = await reserved(limits, "a");
      const two = await reserved(limits, "b");
      expect(two.epoch).toBe(one.epoch);
      await limits.settle(one, 60);
      await limits.settle(two, 1_200);
      expect(await counter(store)).toBe(1_260);
    });

    it("gives back at most what the counter holds", async () => {
      const { store } = make();
      const { epoch } = await store.reserve(DAY_KEY, 100, 600, "epoch-x");
      expect(await store.giveBack(DAY_KEY, 500, epoch)).toBe(100);
      expect(await counter(store)).toBe(0);
      expect(await store.giveBack(DAY_KEY, 1, epoch)).toBe(0);
      expect(await counter(store)).toBe(0);
    });

    it("gives a counter that has no epoch yet the candidate, and keeps it", async () => {
      const { store } = make();
      await store.add(DAY_KEY, 300, 600);
      expect(await store.reserve(DAY_KEY, 100, 600, "epoch-new")).toEqual({
        value: 400,
        epoch: "epoch-new",
      });
      expect(await store.reserve(DAY_KEY, 100, 600, "epoch-other")).toEqual({
        value: 500,
        epoch: "epoch-new",
      });
    });
  });

  it("drops the give-back when only the epoch's key was lost, and starts a new epoch (fail closed)", async () => {
    const server = fakeServer();
    const store = redisStore({ url: STORE_URL }, server.connector, 1_000);
    const limits = limitsOver(store);
    const run = await reserved(limits, "a");
    server.values.delete(epochKey(DAY_KEY));
    await limits.settle(run, 0);
    // The run keeps its whole reservation: the budget is the poorer, never the richer.
    expect(server.values.get(DAY_KEY)).toBe(String(WORST));
    const next = await reserved(limits, "b");
    expect(next.epoch).not.toBe(run.epoch);
    expect(server.values.get(epochKey(DAY_KEY))).toBe(next.epoch);
  });

  it("starts a new epoch when only the counter was lost, so older give-backs are dropped", async () => {
    const server = fakeServer();
    const store = redisStore({ url: STORE_URL }, server.connector, 1_000);
    const limits = limitsOver(store);
    const old = await reserved(limits, "a");
    server.values.delete(DAY_KEY);
    const fresh = await reserved(limits, "b");
    expect(fresh.epoch).not.toBe(old.epoch);
    await limits.settle(old, 0);
    expect(server.values.get(DAY_KEY)).toBe(String(WORST));
  });
});

describe("clientKey", () => {
  const at = (headers: Record<string, string>): Request =>
    new Request(`https://${SITE}/api/agent`, { method: "POST", headers });

  it("is one key locally, whatever the headers say", () => {
    expect(clientKey(at({ "x-vercel-forwarded-for": "203.0.113.7" }), "local")).toBe("loopback");
  });

  it("reads Vercel's header on a deployment, an IPv6 address cut to its /64", () => {
    expect(clientKey(at({ "x-vercel-forwarded-for": "203.0.113.7" }), "deployed")).toBe(
      "203.0.113.7",
    );
    expect(clientKey(at({ "x-vercel-forwarded-for": "2001:DB8:1:2:3:4:5:6" }), "deployed")).toBe(
      "2001:0db8:0001:0002::/64",
    );
    expect(clientKey(at({ "x-forwarded-for": "203.0.113.7" }), "deployed")).toBeNull();
    expect(clientKey(at({ "x-real-ip": "203.0.113.7" }), "deployed")).toBeNull();
  });

  it.each([
    ["::1", "0000:0000:0000:0000::/64"],
    ["2001:db8::", "2001:0db8:0000:0000::/64"],
    ["fe80::1:2", "fe80:0000:0000:0000::/64"],
    ["1:2:3:4:5:6:7:8", "0001:0002:0003:0004::/64"],
    ["1::2::3", null],
    ["1:2:3:4:5:6:7", null],
    ["1:2:3:4:5:6:7:8::", null],
    ["12345::", null],
  ])("cuts %s to %s", (address, block) => {
    expect(ipv6Block(address)).toBe(block);
  });
});

// The reserve and give-back scripts name the day's counter and its epoch key in one EVAL. A
// clustered store refuses an EVAL whose keys hash to different slots (CROSSSLOT), so both keys
// carry the day as a hash tag. The slot is CRC16 (XMODEM) of the hash tag, or of the whole key
// without one, modulo 16384.
describe("the day's keys share a cluster slot", () => {
  function crc16(text: string): number {
    let crc = 0;
    for (const byte of new TextEncoder().encode(text)) {
      crc ^= byte << 8;
      for (let bit = 0; bit < 8; bit += 1) {
        crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
      }
    }
    return crc;
  }
  function slot(key: string): number {
    const open = key.indexOf("{");
    const close = open === -1 ? -1 : key.indexOf("}", open + 1);
    const hashed = close > open + 1 ? key.slice(open + 1, close) : key;
    return crc16(hashed) % 16_384;
  }

  it("computes the slots Redis's own documentation gives", () => {
    expect(crc16("123456789")).toBe(0x31c3);
    expect(slot("somekey")).toBe(11_058);
    expect(slot("{user1000}.following")).toBe(slot("{user1000}.followers"));
  });

  it.each([
    Date.UTC(2026, 11, 21, 0, 0, 0),
    Date.UTC(2026, 11, 21, 23, 59, 59),
    Date.UTC(2027, 1, 28, 12, 0, 0),
  ])("puts the counter and its epoch for %i in one slot", (ms) => {
    const key = dayKey(ms);
    expect(key).toBe(`agent-portfolio:limits:tokens:{${utcDay(ms)}}`);
    expect(epochKey(key)).toBe(`agent-portfolio:limits:tokens:{${utcDay(ms)}}:epoch`);
    expect(slot(epochKey(key))).toBe(slot(key));
  });
});
