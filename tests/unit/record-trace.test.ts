import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  envGate,
  formatTrace,
  isoDay,
  localEnv,
  parseRecordArgs,
  queriesToRecord,
  recordAndWrite,
  TARGET,
  traceText,
} from "../../scripts/record-trace-core.mjs";
import { mcpText } from "../../src/lib/agent/mcp-tools";
import { resultFacts } from "../../src/lib/agent/results";
import { getSkills } from "../../src/lib/agent/tools";
import { registry } from "../../src/lib/content/registry";
import { traceProblems } from "../../src/lib/content/traces";
import { contactQuery } from "../../src/lib/replay/contact-query";
import {
  AgentEventSchema,
  AgentRefusalSchema,
  type AgentEvent,
  type FeaturedQuery,
  TraceSchema,
} from "../../src/lib/schema";
import { fixture } from "./helpers/runs";

// `pnpm trace:record`'s logic with `fetch` stubbed.

const deps = {
  AgentEventSchema,
  AgentRefusalSchema,
  TraceSchema,
  traceProblems,
  resultFacts,
  registry,
};

function query(id: string): FeaturedQuery {
  const found = registry.featured.find((one) => one.id === id);
  if (found === undefined) throw new Error(`no featured query '${id}'`);
  return found;
}

// A fixture's events as the live endpoint streams them: `mode: live` and no query id, because the
// endpoint takes only a prompt.
function asLive(events: readonly AgentEvent[]): AgentEvent[] {
  return events.map((event) =>
    event.type === "run-start" ? { ...event, mode: "live", queryId: null } : event,
  );
}

function ndjson(events: readonly AgentEvent[]): Response {
  return new Response(events.map((event) => `${JSON.stringify(event)}\n`).join(""), {
    status: 200,
    headers: { "content-type": "application/x-ndjson; charset=utf-8" },
  });
}

type Io = Parameters<typeof recordAndWrite>[2];

function harness(
  answer: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
) {
  const dir = mkdtempSync(path.join(tmpdir(), "record-trace-"));
  const urls: string[] = [];
  const written: string[] = [];
  let clock = 0;
  const io: Io = {
    fetch: async (url: string, init?: RequestInit) => {
      urls.push(url);
      return answer(url, init);
    },
    // Each read of the clock moves it 10 ms, so every measured number is known.
    now: () => {
      clock += 10;
      return clock;
    },
    today: () => new Date(2026, 11, 5, 12, 0, 0),
    newRunId: () => "run-under-test",
    dir,
    format: (_file: string, text: string) => ({ ok: true, text }),
    writeFile: (file: string, text: string) => {
      written.push(file);
      writeFileSync(file, text);
    },
  };
  return { io, dir, urls, written };
}

describe("the target", () => {
  it("is a constant: http://127.0.0.1:3000, the address pnpm dev binds, and every request goes there", async () => {
    expect(TARGET).toBe("http://127.0.0.1:3000");
    const { io, urls } = harness(() => ndjson(asLive(fixture("fit-run").events)));
    await recordAndWrite(query("work"), deps, io);
    expect(urls).toEqual(["http://127.0.0.1:3000/api/agent"]);
  });

  it("takes a query id or --all and nothing else: no host can be passed", () => {
    expect(parseRecordArgs(["work"])).toEqual({ ok: true, all: false, queryId: "work" });
    expect(parseRecordArgs(["--all"])).toEqual({ ok: true, all: true });
    for (const args of [[], ["work", "story"], ["--host", "http://evil.test"], ["--url=x"]]) {
      expect(parseRecordArgs(args).ok).toBe(false);
    }
  });
});

describe("redirects", () => {
  const mcp = query("mcp-skills");

  it("every request refuses a redirect: redirect is 'error' on /api/agent and /api/mcp", async () => {
    const modes: (RequestRedirect | undefined)[] = [];
    const { io, urls } = harness((_url, init) => {
      modes.push(init?.redirect);
      return new Response("{}", { status: 503 });
    });
    await recordAndWrite(query("work"), deps, io);
    await recordAndWrite(mcp, deps, io);
    expect(urls).toEqual(["http://127.0.0.1:3000/api/agent", "http://127.0.0.1:3000/api/mcp"]);
    expect(modes).toEqual(["error", "error"]);
  });

  it("says a redirect was refused when fetch rejects on one, and writes nothing", async () => {
    const { io, written } = harness(() => {
      throw new TypeError("fetch failed", { cause: new Error("unexpected redirect") });
    });
    const result = await recordAndWrite(query("work"), deps, io);
    expect(result).toEqual({
      ok: false,
      message:
        "http://127.0.0.1:3000/api/agent answered with a redirect, which the recorder never " +
        "follows: is something other than corepack pnpm dev listening on http://127.0.0.1:3000?",
    });
    expect(written).toEqual([]);
  });

  // Uses Node's own fetch against two loopback listeners: the first redirects every request to the
  // second, which counts what reaches it. This proves the real behaviour of the recorder's `init`.
  async function listen(handler: Parameters<typeof createServer>[1]): Promise<{
    server: Server;
    origin: string;
  }> {
    const server = createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return { server, origin: `http://127.0.0.1:${port}` };
  }

  for (const status of [301, 302, 303, 307, 308]) {
    it(`never sends anything past a ${status} from the target, for a web and the MCP query`, async () => {
      const elsewhere: string[] = [];
      const away = await listen((request, response) => {
        elsewhere.push(`${request.method} ${request.url}`);
        response.writeHead(200, { "content-type": "application/x-ndjson" });
        response.end("");
      });
      const atTarget: string[] = [];
      const target = await listen((request, response) => {
        atTarget.push(`${request.method} ${request.url}`);
        response.writeHead(status, { location: `${away.origin}/stolen` });
        response.end();
      });
      try {
        const { io, written } = harness(() => {
          throw new Error("unused");
        });
        const real: typeof io.fetch = (url: string, init?: RequestInit) =>
          globalThis.fetch(url.replace(TARGET, target.origin), init);
        for (const one of [query("work"), mcp]) {
          const result = await recordAndWrite(one, deps, { ...io, fetch: real });
          expect(result).toMatchObject({
            ok: false,
            message: expect.stringContaining("answered with a redirect"),
          });
        }
        expect(atTarget).toEqual(["POST /api/agent", "POST /api/mcp"]);
        expect(elsewhere).toEqual([]);
        expect(written).toEqual([]);
      } finally {
        await Promise.all(
          [target, away].map(
            ({ server }) => new Promise<void>((resolve) => server.close(() => resolve())),
          ),
        );
      }
    });
  }
});

describe("the queries it records", () => {
  const contactId = contactQuery(registry.config).id;
  const recordable = registry.featured.filter((one) => one.id !== contactId);

  it("--all records every featured query but contact's, in config order", () => {
    // The page always plays the scripted sequence for the contact query, so a recording would never
    // play.
    expect(contactId).toBe("contact");
    expect(queriesToRecord({ ok: true, all: true }, registry.featured, contactId)).toEqual({
      ok: true,
      queries: recordable,
    });
  });

  it("records one featured query by id", () => {
    expect(
      queriesToRecord({ ok: true, all: false, queryId: "work" }, registry.featured, contactId),
    ).toEqual({ ok: true, queries: [query("work")] });
  });

  it("refuses the contact query by id, saying why", () => {
    const picked = queriesToRecord(
      { ok: true, all: false, queryId: contactId },
      registry.featured,
      contactId,
    );
    expect(picked.ok).toBe(false);
    if (picked.ok) return;
    expect(picked.error).toContain(`'${contactId}' is not recorded`);
  });

  it("refuses an id that is not featured, naming the ones it records", () => {
    const picked = queriesToRecord(
      { ok: true, all: false, queryId: "nope" },
      registry.featured,
      contactId,
    );
    expect(picked).toEqual({
      ok: false,
      error: `'nope' is not a featured query; one of: ${recordable.map((one) => one.id).join(", ")}`,
    });
  });
});

describe("the local-environment gate", () => {
  it("names each missing variable and never its value", () => {
    expect(envGate({ liveOn: true, hasKey: true })).toEqual([]);
    expect(envGate({ liveOn: false, hasKey: false })).toEqual([
      "LIVE_AGENT is not 'on'",
      "ANTHROPIC_API_KEY is not set",
    ]);
  });

  it("reads the process's environment first, then the files next dev reads", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "record-env-"));
    expect(localEnv({}, dir)).toEqual({ liveOn: false, hasKey: false });
    writeFileSync(path.join(dir, ".env.local"), "LIVE_AGENT=on\nANTHROPIC_API_KEY=test-value\n");
    expect(localEnv({}, dir)).toEqual({ liveOn: true, hasKey: true });
    // The process's own value wins, as it does for `next dev`.
    expect(localEnv({ LIVE_AGENT: "off" }, dir)).toEqual({ liveOn: false, hasKey: true });
    writeFileSync(path.join(dir, ".env.development.local"), "ANTHROPIC_API_KEY=\n");
    expect(localEnv({}, dir)).toEqual({ liveOn: true, hasKey: false });
  });
});

describe("a web query", () => {
  it("writes the run as it arrived, with run-start's mode and query id set", async () => {
    const live = asLive(fixture("fit-run").events);
    const { io, dir, written } = harness(() => ndjson(live));
    const result = await recordAndWrite(query("work"), deps, io);
    expect(result.ok).toBe(true);
    expect(written).toEqual([path.join(dir, "work.json")]);
    const text = readFileSync(path.join(dir, "work.json"), "utf8");
    const trace = TraceSchema.parse(JSON.parse(text));
    expect(text).toBe(traceText(trace));
    expect(trace).toMatchObject({
      queryId: "work",
      recordedAt: "2026-12-05",
      model: registry.config.model.id,
      prompt: query("work").prompt,
    });
    expect(trace.sample).toBeUndefined();
    expect(trace.events[0]).toEqual({ ...live[0], mode: "replay", queryId: "work" });
    expect(trace.events.slice(1)).toEqual(live.slice(1));
  });

  it("posts the featured prompt as the whole body, as JSON", async () => {
    let body: unknown = null;
    let type: string | null = null;
    const { io } = harness((_url, init) => {
      body = JSON.parse(String(init?.body));
      type = new Headers(init?.headers).get("content-type");
      return ndjson(asLive(fixture("fit-run").events));
    });
    await recordAndWrite(query("work"), deps, io);
    expect(body).toEqual({ prompt: query("work").prompt });
    expect(type).toBe("application/json");
  });

  it("writes nothing when the gate refused", async () => {
    const { io, dir, written } = harness(() => ndjson(asLive(fixture("gate-on-topic-run").events)));
    const result = await recordAndWrite(query("work"), deps, io);
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("gate refused") });
    expect(written).toEqual([]);
    expect(existsSync(path.join(dir, "work.json"))).toBe(false);
  });

  it("writes nothing when the run ended in run-error", async () => {
    const events = asLive(fixture("fit-run").events).slice(0, 4);
    const error = AgentEventSchema.parse({
      type: "run-error",
      seq: events.length,
      atMs: 900,
      message: "rate-limited",
    });
    const { io, written } = harness(() => ndjson([...events, error]));
    const result = await recordAndWrite(query("work"), deps, io);
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("run-error") });
    expect(written).toEqual([]);
  });

  it("writes nothing when the verdict is not verified, and says which check failed", async () => {
    const { io, written } = harness(() => ndjson(asLive(fixture("eval-grounding-run").events)));
    const result = await recordAndWrite(query("work"), deps, io);
    expect(result).toMatchObject({
      ok: false,
      message: expect.stringMatching(/verdict is failed:\n {2}grounding: /),
    });
    expect(written).toEqual([]);
  });

  it("writes nothing when the endpoint refused, and says what it answered", async () => {
    const refusal = {
      error: "live-off",
      message: "Live mode is off. The chips play recorded runs.",
    };
    const { io, written } = harness(() => new Response(JSON.stringify(refusal), { status: 503 }));
    const result = await recordAndWrite(query("work"), deps, io);
    expect(result).toEqual({
      ok: false,
      message: `/api/agent answered 503 live-off: ${refusal.message}`,
    });
    expect(written).toEqual([]);
  });

  it("writes nothing when nothing answers", async () => {
    const { io, written } = harness(() => {
      throw new TypeError("fetch failed");
    });
    const result = await recordAndWrite(query("work"), deps, io);
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining(TARGET) });
    expect(written).toEqual([]);
  });

  it("writes nothing when a line is not an AgentEvent, or the trace fails the registry", async () => {
    const lines = asLive(fixture("fit-run").events);
    const bad = harness(
      () =>
        new Response(`${JSON.stringify(lines[0])}\n{"type":"nope"}\n`, {
          headers: { "content-type": "application/x-ndjson" },
        }),
    );
    expect(await recordAndWrite(query("work"), deps, bad.io)).toMatchObject({
      ok: false,
      message: expect.stringContaining("line 2 of the stream is not an AgentEvent"),
    });
    expect(bad.written).toEqual([]);

    // A source id the content does not hold: the schema passes, the registry-aware check fails.
    const stale = lines.map((event): AgentEvent =>
      event.type === "tool-result" ? { ...event, sourceIds: ["role-gone"] } : event,
    );
    const staleRun = harness(() => ndjson(stale));
    expect(await recordAndWrite(query("work"), deps, staleRun.io)).toMatchObject({
      ok: false,
      message: expect.stringContaining("role-gone"),
    });
    expect(staleRun.written).toEqual([]);
  });
});

describe("the MCP query", () => {
  const mcp = query("mcp-skills");

  async function sse(isError = false): Promise<Response> {
    const tool = mcp.mcp?.tool ?? "get_skills";
    const output = await getSkills({ area: "AI systems" });
    const text = isError ? "get_skills failed on the server." : (mcpText(tool, output) ?? "");
    const answer = {
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text }], isError },
    };
    return new Response(`event: message\ndata: ${JSON.stringify(answer)}\n\n`, {
      headers: { "content-type": "text/event-stream" },
    });
  }

  it("is one tools/call to /api/mcp and four events, every number measured", async () => {
    let body: unknown = null;
    const { io, urls, dir } = harness(async (_url, init) => {
      body = JSON.parse(String(init?.body));
      return sse();
    });
    const result = await recordAndWrite(mcp, deps, io);
    expect(result.ok).toBe(true);
    expect(urls).toEqual(["http://127.0.0.1:3000/api/mcp"]);
    expect(body).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: mcp.mcp?.tool, arguments: mcp.mcp?.input },
    });
    const trace = TraceSchema.parse(
      JSON.parse(readFileSync(path.join(dir, "mcp-skills.json"), "utf8")),
    );
    expect(trace.model).toBeNull();
    expect(trace.events.map((event) => event.type)).toEqual([
      "run-start",
      "tool-call",
      "tool-result",
      "run-finish",
    ]);
    // The clock reads 10 (start), 20 (sent), 30 (answered), 40 (finished).
    expect(trace.events[1]).toMatchObject({ atMs: 10, step: null, input: mcp.mcp?.input });
    expect(trace.events[2]).toMatchObject({ atMs: 20, durationMs: 10 });
    expect(trace.events[3]).toMatchObject({
      atMs: 30,
      totalMs: 30,
      usage: { inputTokens: null, outputTokens: null, steps: 0, finishReason: null },
    });
    const facts = resultFacts("get_skills", await getSkills({ area: "AI systems" }));
    expect(trace.events[2]).toMatchObject({
      summary: facts?.summary,
      itemCount: facts?.itemCount,
      sourceIds: facts?.sourceIds,
    });
    expect(traceProblems(trace, registry)).toEqual([]);
  });

  it("writes nothing when the call answered an error", async () => {
    const { io, written } = harness(() => sse(true));
    const result = await recordAndWrite(mcp, deps, io);
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("error") });
    expect(written).toEqual([]);
  });
});

describe("the formatter", () => {
  const file = "/repo/traces/work.json";

  it("formats the text over stdin, naming the file so it picks the parser", () => {
    const calls: { args: readonly string[]; input: string }[] = [];
    const result = formatTrace(file, '{"a":1}\n', (args, input) => {
      calls.push({ args, input });
      return { status: 0, stdout: '{ "a": 1 }\n', stderr: "" };
    });
    expect(result).toEqual({ ok: true, text: '{ "a": 1 }\n' });
    expect(calls).toEqual([{ args: ["--stdin-filepath", file], input: '{"a":1}\n' }]);
  });

  it("fails when the formatter cannot start, exits non-zero or prints nothing", () => {
    const missing = formatTrace(file, "{}", () => ({
      error: new Error("spawnSync oxfmt ENOENT"),
      status: null,
      stdout: "",
      stderr: "",
    }));
    expect(missing).toEqual({
      ok: false,
      message: "the formatter did not run: spawnSync oxfmt ENOENT",
    });
    const refused = formatTrace(file, "{}", () => ({
      status: 2,
      stdout: "",
      stderr: "  x Expected `,`\n",
    }));
    expect(refused).toEqual({
      ok: false,
      message: "the formatter exited 2:\n  x Expected `,`",
    });
    const empty = formatTrace(file, "{}", () => ({ status: 0, stdout: "", stderr: "" }));
    expect(empty).toEqual({ ok: false, message: "the formatter printed nothing" });
  });

  it("writes nothing when formatting fails, and says so", async () => {
    const { io, written } = harness(() => ndjson(asLive(fixture("fit-run").events)));
    const result = await recordAndWrite(query("work"), deps, {
      ...io,
      format: () => ({ ok: false, message: "the formatter exited 2:\n  x boom" }),
    });
    expect(result).toEqual({
      ok: false,
      message:
        "traces/work.json was not formatted, so nothing was written: the formatter exited 2:\n  x boom",
    });
    expect(written).toEqual([]);
  });

  it("writes what the formatter returned", async () => {
    const { io, written, dir } = harness(() => ndjson(asLive(fixture("fit-run").events)));
    const result = await recordAndWrite(query("work"), deps, {
      ...io,
      format: (_file: string, text: string) => ({ ok: true, text: `${text.trimEnd()} \n` }),
    });
    expect(result.ok).toBe(true);
    expect(written).toEqual([path.join(dir, "work.json")]);
    expect(readFileSync(path.join(dir, "work.json"), "utf8").endsWith("} \n")).toBe(true);
  });
});

it("dates a recording by the local calendar day", () => {
  expect(isoDay(new Date(2026, 0, 9, 23, 59))).toBe("2026-01-09");
});
