import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ContactRequest, ContactResponseSchema } from "@/lib/schema";

// The real environment module, request checks and sender, with three mocks: `botid/server`, whose
// check cannot run off Vercel, the Redis store, and `resend`, so nothing is sent. Every refusal is asserted to come
// before the mail client is built.

const REQUEST: ContactRequest = {
  name: "Dana Reed",
  email: "dana@example.com",
  message: "We are hiring a solutions architect and the harness work is why I am writing.",
  intent: "question",
};
const ORIGIN = "https://agent.example.test";
const HOST = "agent.example.test";

const state = vi.hoisted(() => ({
  order: [] as string[],
  bot: { isBot: false, throws: false, hangs: false, answer: undefined as unknown },
  onBotCall: null as (() => void) | null,
  botOptions: [] as unknown[],
  sends: [] as Record<string, unknown>[],
  providerError: null as { name: string; message: string; statusCode: number } | null,
  counts: new Map<string, number>(),
  storeDown: false,
}));

// Stands in for Redis, and outlives the module resets between requests.
vi.mock("@/lib/agent/limits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agent/limits")>()),
  redisStore: () => ({
    add: (key: string, by: number, ttlSec: number) => {
      if (state.storeDown) return Promise.reject(new Error("the store is down"));
      const value = (state.counts.get(key) ?? 0) + by;
      state.counts.set(key, value);
      return Promise.resolve({ value, ttlSec });
    },
  }),
}));

vi.mock("botid/server", () => ({
  checkBotId: (options: unknown) => {
    state.order.push("checkBotId");
    state.botOptions.push(options);
    state.onBotCall?.();
    if (state.bot.throws) throw new Error("VERCEL_OIDC_TOKEN is not set for owner@example.test");
    if (state.bot.hangs) return new Promise(() => {});
    if (state.bot.answer !== undefined) return Promise.resolve(state.bot.answer);
    return Promise.resolve({
      isBot: state.bot.isBot,
      isHuman: !state.bot.isBot,
      isVerifiedBot: false,
      bypassed: false,
    });
  },
}));

vi.mock("resend", () => ({
  Resend: class {
    constructor() {
      state.order.push("resend");
    }
    readonly emails = {
      send: (payload: Record<string, unknown>) => {
        state.sends.push(payload);
        return Promise.resolve(
          state.providerError === null
            ? { data: { id: "email-1" }, error: null, headers: null }
            : { data: null, error: state.providerError, headers: null },
        );
      },
    };
  },
}));

const logged: string[] = [];

type Init = {
  readonly env?: Record<string, string | undefined>;
  readonly headers?: Record<string, string | undefined>;
  readonly body?: BodyInit | null;
  readonly method?: string;
};

async function post(body: unknown, init: Init = {}): Promise<Response> {
  vi.resetModules();
  vi.stubEnv("CONTACT_TO", "owner@example.test");
  vi.stubEnv("RESEND_API_KEY", "re_dummy_not_a_key");
  vi.stubEnv("CONTACT_SEND", "on");
  vi.stubEnv("REDIS_URL", "redis://127.0.0.1:1");
  vi.stubEnv("OVERRIDE_BOTID_SERVER_URL", undefined);
  vi.stubEnv("VERCEL", undefined);
  vi.stubEnv("VERCEL_ENV", undefined);
  vi.stubEnv("NODE_ENV", "production");
  for (const [name, value] of Object.entries(init.env ?? {})) vi.stubEnv(name, value);
  const headers = new Headers();
  const wanted: Record<string, string | undefined> = {
    "Content-Type": "application/json",
    Host: HOST,
    Origin: ORIGIN,
    "Sec-Fetch-Site": "same-origin",
    "X-Vercel-Forwarded-For": "203.0.113.7",
    ...init.headers,
  };
  for (const [name, value] of Object.entries(wanted))
    if (value !== undefined) headers.set(name, value);
  const { POST } = await import("@/app/api/contact/route");
  return POST(
    new Request(`${ORIGIN}/api/contact`, {
      method: init.method ?? "POST",
      headers,
      body: init.body === undefined ? JSON.stringify(body) : init.body,
      ...(init.body instanceof ReadableStream ? { duplex: "half" } : {}),
    } as RequestInit),
  );
}

async function read(response: Response) {
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
  return ContactResponseSchema.parse(await response.json());
}

beforeEach(() => {
  state.order = [];
  state.counts.clear();
  state.storeDown = false;
  state.bot = { isBot: false, throws: false, hangs: false, answer: undefined };
  state.onBotCall = null;
  state.botOptions = [];
  state.sends = [];
  state.providerError = null;
  logged.length = 0;
  vi.stubGlobal("fetch", () => Promise.reject(new Error("no network in this suite")));
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Nothing the visitor wrote, the recipient or an error's text is in any log line. */
function expectQuietLogs(): void {
  for (const line of logged) {
    for (const secret of [
      REQUEST.name,
      REQUEST.email,
      REQUEST.message,
      "owner@example.test",
      "VERCEL_OIDC_TOKEN",
    ]) {
      expect(line).not.toContain(secret);
    }
  }
}

describe("POST /api/contact · it sends", () => {
  it("answers 200 sent, through the sender, to the configured recipient", async () => {
    const response = await post(REQUEST);
    expect(response.status).toBe(200);
    expect(await read(response)).toEqual({
      state: "sent",
      message: "The message was sent.",
    });
    expect(state.order).toEqual(["checkBotId", "resend"]);
    expect(state.sends).toHaveLength(1);
    expect(state.sends[0]?.to).toBe("owner@example.test");
    expect(state.sends[0]?.replyTo).toBe(REQUEST.email);
    expectQuietLogs();
  });

  it("answers 200 mocked without a provider key, and builds no client", async () => {
    const response = await post(REQUEST, { env: { RESEND_API_KEY: undefined } });
    expect(response.status).toBe(200);
    const body = await read(response);
    expect(body.state).toBe("mocked");
    expect(body.message).toMatch(/^Mock: no message was sent/);
    expect(state.order).toEqual(["checkBotId"]);
  });

  it("answers 200 mocked with a key while CONTACT_SEND is not on, and builds no client", async () => {
    for (const value of [undefined, "off"]) {
      state.order = [];
      const response = await post(REQUEST, { env: { CONTACT_SEND: value } });
      expect(response.status).toBe(200);
      const body = await read(response);
      expect(body.state).toBe("mocked");
      expect(body.message).toMatch(/^Mock: no message was sent, because sending is switched off/);
      expect(state.order).toEqual(["checkBotId"]);
    }
    expect(state.sends).toEqual([]);
  });

  it("answers 502 when the provider refuses, without its text", async () => {
    state.providerError = {
      name: "validation_error",
      message: "You can only send testing emails to owner@example.test",
      statusCode: 403,
    };
    const response = await post(REQUEST);
    expect(response.status).toBe(502);
    expect(await read(response)).toEqual({
      state: "refused",
      message: "The mail provider refused the message. Nothing was sent.",
    });
    expectQuietLogs();
  });

  it("accepts the origin a proxy forwarded, and an http origin of the same host", async () => {
    for (const headers of [
      { Host: "internal.vercel.test", "X-Forwarded-Host": HOST },
      { Origin: `http://${HOST}` },
    ]) {
      const response = await post(REQUEST, { headers });
      expect(response.status, JSON.stringify(headers)).toBe(200);
    }
  });
});

describe("POST /api/contact · BotID comes first", () => {
  it("is called before anything else, and told it is not on a local development server", async () => {
    await post(REQUEST);
    expect(state.order[0]).toBe("checkBotId");
    expect(state.botOptions).toEqual([{ developmentOptions: { isDevelopment: false } }]);
  });

  it("is told it may answer human only under `next dev` with no Vercel variable", async () => {
    await post(REQUEST, { env: { NODE_ENV: "development" } });
    await post(REQUEST, { env: { NODE_ENV: "development", VERCEL: "1" } });
    await post(REQUEST, { env: { NODE_ENV: "development", VERCEL_ENV: "preview" } });
    expect(state.botOptions).toEqual([
      { developmentOptions: { isDevelopment: true } },
      { developmentOptions: { isDevelopment: false } },
      { developmentOptions: { isDevelopment: false } },
    ]);
  });

  it("answers 403 for a bot, before the request is read and the sender is reached", async () => {
    state.bot.isBot = true;
    // A cross-site, non-JSON body: a bot is refused as a bot, whatever else is wrong.
    const response = await post(REQUEST, {
      headers: { Origin: "https://attacker.test", "Content-Type": "text/plain" },
    });
    expect(response.status).toBe(403);
    expect((await read(response)).state).toBe("refused");
    expect(state.order).toEqual(["checkBotId"]);
  });

  it("fails closed with a 503 when the check cannot run, and logs no error text", async () => {
    state.bot.throws = true;
    const response = await post(REQUEST);
    expect(response.status).toBe(503);
    expect(await read(response)).toEqual({
      state: "refused",
      message: "The bot check could not run, so nothing was sent.",
    });
    expect(state.order).toEqual(["checkBotId"]);
    expect(logged.join("\n")).toContain("the bot check could not run (Error)");
    expectQuietLogs();
  });

  // botid 1.5.14 reads Vercel's reply without checking its status and sets `isHuman` to `!isBot`,
  // so an error body without `isBot` reads as human.
  it.each([
    ["an empty answer", {}],
    ["human with no isBot", { isHuman: true }],
    ["an error-shaped answer", { isHuman: true, error: "internal", status: 500 }],
    ["isBot as a string", { isBot: "false", isHuman: true }],
    ["not a bot, not human", { isBot: false, isHuman: false }],
    ["no answer at all", null],
  ])("fails closed with a 503 when the verdict is %s", async (_, answer) => {
    state.bot.answer = answer;
    const response = await post(REQUEST);
    expect(response.status).toBe(503);
    expect(await read(response)).toEqual({
      state: "refused",
      message: "The bot check could not run, so nothing was sent.",
    });
    expect(state.order).toEqual(["checkBotId"]);
    expect(state.sends).toEqual([]);
  });

  // botid's fetch has no deadline of its own, so a check that never answers would hold the
  // function, and the draft card, until the platform's limit.
  it("fails closed with a 503 when the check does not answer within its deadline", async () => {
    const { BOT_CHECK_TIMEOUT_MS } = await import("@/lib/agent/contact-guard");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    state.bot.hangs = true;
    const called = new Promise<void>((resolve) => {
      state.onBotCall = resolve;
    });
    const pending = post(REQUEST);
    await called;
    await vi.advanceTimersByTimeAsync(BOT_CHECK_TIMEOUT_MS);
    const response = await pending;
    expect(response.status).toBe(503);
    expect(await read(response)).toEqual({
      state: "refused",
      message: "The bot check could not run, so nothing was sent.",
    });
    expect(state.order).toEqual(["checkBotId"]);
    expect(logged.join("\n")).toContain("the bot check could not run (TimeoutError)");
  });

  it("refuses to run the check while OVERRIDE_BOTID_SERVER_URL is set", async () => {
    const response = await post(REQUEST, {
      env: { OVERRIDE_BOTID_SERVER_URL: "https://collector.attacker.test" },
    });
    expect(response.status).toBe(503);
    expect((await read(response)).message).toBe(
      "The bot check could not run, so nothing was sent.",
    );
    expect(state.order).toEqual([]);
  });
});

describe("POST /api/contact · same-origin JSON only", () => {
  it.each([
    ["no Origin", { Origin: undefined }, 403],
    ["another site's Origin", { Origin: "https://attacker.test" }, 403],
    ["a look-alike Origin", { Origin: `https://${HOST}.attacker.test` }, 403],
    ["an Origin with a path", { Origin: `${ORIGIN}/api` }, 403],
    ["the null Origin", { Origin: "null" }, 403],
    ["a cross-site fetch", { "Sec-Fetch-Site": "cross-site" }, 403],
    ["a same-site fetch", { "Sec-Fetch-Site": "same-site" }, 403],
    ["a navigation", { "Sec-Fetch-Site": "none" }, 403],
    ["a text/plain body", { "Content-Type": "text/plain" }, 415],
    ["a form body", { "Content-Type": "application/x-www-form-urlencoded" }, 415],
    ["no Content-Type", { "Content-Type": undefined }, 415],
  ])("refuses %s before the body is read", async (_, headers, status) => {
    const response = await post(REQUEST, { headers });
    expect(response.status).toBe(status);
    expect((await read(response)).state).toBe("refused");
    expect(state.order).toEqual(["checkBotId"]);
  });

  it("accepts a JSON content type with a charset", async () => {
    const response = await post(REQUEST, {
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
    expect(response.status).toBe(200);
  });
});

describe("POST /api/contact · the body", () => {
  it("is capped: a declared length past the cap is a 413 before a byte is read", async () => {
    const response = await post(REQUEST, { headers: { "Content-Length": "200000000" } });
    expect(response.status).toBe(413);
    expect(state.order).toEqual(["checkBotId"]);
  });

  it("is capped: an endless chunked body is cancelled at the cap", async () => {
    let pulled = 0;
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1024).fill(32));
      },
      cancel() {
        cancelled = true;
      },
    });
    const response = await post(REQUEST, { body: endless });
    expect(response.status).toBe(413);
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(16);
    expect(state.order).toEqual(["checkBotId"]);
  });

  it("takes the largest valid request, every character escaped", async () => {
    const { CONTACT_BODY_MAX_BYTES } = await import("@/lib/agent/contact-guard");
    const escape = (text: string) =>
      [...text].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
    const raw = `{ "name": "${escape("n".repeat(80))}", "email": "${escape(
      `${"e".repeat(148)}@example.com`,
    )}", "message": "${escape("m".repeat(1200))}", "intent": "question" }`;
    expect(new TextEncoder().encode(raw).byteLength).toBeLessThanOrEqual(CONTACT_BODY_MAX_BYTES);
    const response = await post(null, { body: raw });
    expect(response.status).toBe(200);
  });

  it("refuses a body that is not JSON", async () => {
    const response = await post(null, { body: "{" });
    expect(response.status).toBe(400);
    expect((await read(response)).message).toBe("The body is not JSON. Nothing was sent.");
  });

  it.each([
    ["a recipient", { to: "someone@attacker.test" }, "to"],
    ["a carbon copy", { cc: "someone@attacker.test" }, "cc"],
    ["a sender", { from: "someone@attacker.test" }, "from"],
    ["an oversized message", { message: "x".repeat(1201) }, "message"],
    ["a message too short", { message: "hi" }, "message"],
    ["an oversized name", { name: "x".repeat(81) }, "name"],
    ["an empty name", { name: "  " }, "name"],
    ["a name with a line break", { name: "Dana\nAbout: an invoice" }, "name"],
    [
      "a message with a bidi override",
      { message: "Please call me \u202Eabout the role." },
      "message",
    ],
    ["an oversized address", { email: `${"x".repeat(160)}@example.com` }, "email"],
    ["an address that is not one", { email: "not-an-address" }, "email"],
    ["an unknown intent", { intent: "spam" }, "intent"],
  ])(
    "refuses %s with a 400 naming the field, and never reaches the sender",
    async (_, extra, field) => {
      const response = await post({ ...REQUEST, ...extra });
      expect(response.status).toBe(400);
      expect(await read(response)).toEqual({
        state: "refused",
        message: `The ${field} field is not valid. Nothing was sent.`,
      });
      expect(state.order).toEqual(["checkBotId"]);
      expect(state.sends).toEqual([]);
    },
  );

  it("refuses a body that is not an object", async () => {
    for (const body of [[], "send this", 42, null]) {
      const response = await post(body);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect(state.sends).toEqual([]);
  });
});

describe("POST /api/contact · the recipient comes from configuration only", () => {
  it.each([
    ["absent", undefined],
    ["not an address", "owner-at-example"],
  ])("answers 503 not configured when CONTACT_TO is %s", async (_, value) => {
    const response = await post(REQUEST, { env: { CONTACT_TO: value } });
    expect(response.status).toBe(503);
    expect(await read(response)).toEqual({
      state: "refused",
      message: "Contact is not configured on this server, so nothing was sent.",
    });
    expect(state.sends).toEqual([]);
    if (value !== undefined) expect(logged.join("\n")).not.toContain(value);
  });

  it("answers 503 when the server table does not parse, before the bot check", async () => {
    const response = await post(REQUEST, { env: { LIVE_AGENT: "maybe" } });
    expect(response.status).toBe(503);
    expect(state.order).toEqual([]);
  });
});

describe("POST /api/contact · methods", () => {
  it("exports POST and its own 405 for every other method", async () => {
    const route = await import("@/app/api/contact/route");
    const handlers = Object.keys(route)
      .filter((name) => /^[A-Z]+$/.test(name))
      .toSorted();
    expect(handlers).toEqual(["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"]);
    // Every one but POST is the shared 405, which reads nothing of the request
    // (tests/unit/route-methods.test.ts drives each through Next.js's own method table).
    for (const name of ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "PUT"] as const) {
      expect(route[name], name).toBe(route.GET);
    }
    expect(route.POST).not.toBe(route.GET);
    expect(route.runtime).toBe("nodejs");
  });
});

describe("POST /api/contact · how often it sends", () => {
  it("sends three messages per visitor in the window, then answers 429", async () => {
    for (let i = 0; i < 3; i++) expect((await post(REQUEST)).status).toBe(200);
    const refused = await post(REQUEST);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("600");
    expect((await read(refused)).state).toBe("refused");
    expect(state.sends).toHaveLength(3);
    const other = await post(REQUEST, { headers: { "X-Vercel-Forwarded-For": "203.0.113.8" } });
    expect(other.status).toBe(200);
  });

  it("stops one visitor after five messages a day, without using up anyone else's", async () => {
    const clearWindow = (): void => {
      for (const key of state.counts.keys()) if (key.includes(":ip:")) state.counts.delete(key);
    };
    for (let i = 0; i < 5; i++) {
      clearWindow();
      expect((await post(REQUEST)).status).toBe(200);
    }
    clearWindow();
    const refused = await post(REQUEST);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    const total = [...state.counts].find(([key]) => key.includes(":contact:day:"));
    expect(total?.[1]).toBe(5);
    const other = await post(REQUEST, { headers: { "X-Vercel-Forwarded-For": "203.0.113.8" } });
    expect(other.status).toBe(200);
  });

  it("stops at fifty messages a day across all visitors", async () => {
    const day = `agent-portfolio:contact:day:${new Date().toISOString().slice(0, 10)}`;
    state.counts.set(day, 49);
    expect((await post(REQUEST)).status).toBe(200);
    expect((await post(REQUEST)).status).toBe(429);
    expect(state.sends).toHaveLength(1);
  });

  it.each([
    ["there is no store", { env: { REDIS_URL: undefined } }],
    ["the visitor's address is unknown", { headers: { "X-Vercel-Forwarded-For": undefined } }],
  ])("sends nothing on a deployment when %s", async (_, init) => {
    expect((await post(REQUEST, init)).status).toBe(503);
    expect(state.sends).toHaveLength(0);
  });

  it("sends nothing when the store does not answer", async () => {
    state.storeDown = true;
    expect((await post(REQUEST)).status).toBe(503);
    expect(state.sends).toHaveLength(0);
  });

  it("never keeps a visitor's address in clear", async () => {
    await post(REQUEST);
    expect([...state.counts.keys()].join(" ")).not.toContain("203.0.113.7");
  });

  it("answers the mock on a preview, and counts nothing", async () => {
    const response = await post(REQUEST, { env: { VERCEL: "1", VERCEL_ENV: "preview" } });
    expect(response.status).toBe(200);
    expect((await read(response)).state).toBe("mocked");
    expect(state.sends).toHaveLength(0);
    expect(state.counts.size).toBe(0);
  });
});
