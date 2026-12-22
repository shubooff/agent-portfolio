// The testable parts of `pnpm trace:record`. The application's schemas and functions are passed in
// as `deps`, so the tests can import them and stub `fetch`.

import { readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import * as z from "zod";

/**
 * Where the recorder posts, and nowhere else: no flag, variable or argument changes it. It is the
 * address and not `localhost`, because macOS tries `::1` first, where another listener could answer.
 */
export const TARGET = "http://127.0.0.1:3000";

/** The MCP protocol revision the recorder speaks. */
export const MCP_PROTOCOL = "2025-06-18";

const USAGE = "usage: pnpm trace:record <queryId> | --all";

/**
 * @param {readonly string[]} args `process.argv.slice(2)`
 * @returns {{ ok: true, all: true } | { ok: true, all: false, queryId: string } | { ok: false, error: string }}
 */
export function parseRecordArgs(args) {
  if (args.length !== 1) return { ok: false, error: USAGE };
  const [only] = args;
  if (only === "--all") return { ok: true, all: true };
  if (only.startsWith("-") || only.trim() === "") {
    return { ok: false, error: `unknown argument '${only}'\n${USAGE}` };
  }
  return { ok: true, all: false, queryId: only };
}

/**
 * The featured queries a call records, in config order. The contact query is left out of `--all` and
 * refused by id, because the page always plays the scripted sequence for it.
 *
 * @param {{ ok: true, all: true } | { ok: true, all: false, queryId: string }} args what `parseRecordArgs` accepted
 * @param {readonly { id: string }[]} featured the registry's featured queries
 * @param {string} contactId the contact query's id (`contactQuery` in src/lib/replay)
 */
export function queriesToRecord(args, featured, contactId) {
  const recordable = featured.filter((query) => query.id !== contactId);
  if (args.all) return { ok: true, queries: recordable };
  if (args.queryId === contactId) {
    return {
      ok: false,
      error:
        `'${contactId}' is not recorded: the page plays the scripted contact sequence for it ` +
        "instead of a recording",
    };
  }
  const queries = recordable.filter((query) => query.id === args.queryId);
  if (queries.length === 0) {
    return {
      ok: false,
      error: `'${args.queryId}' is not a featured query; one of: ${recordable.map((query) => query.id).join(", ")}`,
    };
  }
  return { ok: true, queries };
}

// The files `next dev` reads, highest precedence first, after the process's own environment.
const DEV_ENV_FILES = [".env.development.local", ".env.local", ".env.development", ".env"];

/**
 * Whether the two variables the live endpoint needs are set where `next dev` would find them.
 * Presence only: the values are read to compare, never kept, returned or printed.
 *
 * @param {Readonly<Record<string, string | undefined>>} processEnv
 * @param {string} dir the directory `next dev` runs in
 * @returns {{ liveOn: boolean, hasKey: boolean }}
 */
export function localEnv(processEnv, dir) {
  /** @type {(name: string) => string | undefined} */
  const valueOf = (name) => {
    const own = processEnv[name];
    if (own !== undefined) return own;
    for (const file of DEV_ENV_FILES) {
      let text;
      try {
        text = readFileSync(path.join(dir, file), "utf8");
      } catch {
        continue;
      }
      const value = parseEnv(text)[name];
      if (value !== undefined) return value;
    }
    return undefined;
  };
  return {
    liveOn: valueOf("LIVE_AGENT") === "on",
    hasKey: (valueOf("ANTHROPIC_API_KEY") ?? "").trim() !== "",
  };
}

/**
 * What is missing before a recording can start. It holds the variables' names, never a value.
 *
 * @param {{ liveOn: boolean, hasKey: boolean }} local
 * @returns {readonly string[]} one line per missing variable; empty when both are there
 */
export function envGate(local) {
  const missing = [];
  if (!local.liveOn) missing.push("LIVE_AGENT is not 'on'");
  if (!local.hasKey) missing.push("ANTHROPIC_API_KEY is not set");
  return missing;
}

/** The local calendar day, `YYYY-MM-DD`, for the envelope's `recordedAt`. */
export function isoDay(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const ms = (value) => Math.max(0, Math.round(value));

/** The text a trace file holds: JSON with a two-space indent and a trailing newline. */
export function traceText(trace) {
  return `${JSON.stringify(trace, null, 2)}\n`;
}

const RpcAnswerSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.number(), z.string(), z.null()]),
  result: z
    .object({
      content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
      isError: z.boolean().optional(),
    })
    .optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});

function fail(message) {
  return { ok: false, message };
}

function failingChecks(checks) {
  return checks
    .filter((check) => !check.pass)
    .map((check) => `  ${check.name}: ${check.detail}`)
    .join("\n");
}

// What a run that is not written did, from its own events, so the reason can be read without the
// file.
export function runSummary(events) {
  const lines = [];
  for (const event of events) {
    if (event.type === "tool-call") {
      lines.push(`  call ${event.tool} ${JSON.stringify(event.input)}`);
    } else if (event.type === "tool-result") {
      lines.push(`  result ${event.tool}: ${event.summary} [${event.sourceIds.join(", ")}]`);
    } else if (event.type === "tool-error") {
      lines.push(`  error ${event.tool}: ${event.message}`);
    } else if (event.type === "approval-request") {
      lines.push(`  approval-request ${event.tool}`);
    }
  }
  const text = events
    .filter((event) => event.type === "text-delta")
    .map((event) => event.text)
    .join("");
  lines.push(`  text: ${text === "" ? "(none)" : JSON.stringify(text)}`);
  return lines.join("\n");
}

/**
 * Every request the recorder sends goes through here, with `redirect: "error"`. `fetch` follows
 * redirects by default, so another listener on the port could pass the prompt on to any host and have
 * its answer recorded.
 */
async function reach(io, url, init) {
  try {
    return { ok: true, response: await io.fetch(url, { ...init, redirect: "error" }) };
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : "";
    if (/redirect/i.test(cause)) {
      return {
        ok: false,
        message:
          `${url} answered with a redirect, which the recorder never follows: ` +
          `is something other than corepack pnpm dev listening on ${TARGET}?`,
      };
    }
    return {
      ok: false,
      message: `nothing answered at ${TARGET}: start the dev server first (corepack pnpm dev)`,
    };
  }
}

/**
 * Records a web query from `/api/agent`'s NDJSON stream. A refused gate, a `run-error` or a verdict
 * other than `verified` is a failure, because the featured runs must be ones that worked.
 */
async function recordWeb(query, deps, io) {
  const reached = await reach(io, `${TARGET}/api/agent`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: query.prompt }),
  });
  if (!reached.ok) return reached;
  const { response } = reached;
  const type = response.headers.get("content-type") ?? "";
  const text = await response.text();
  if (!response.ok || !type.startsWith("application/x-ndjson")) {
    let refusal = null;
    try {
      const parsed = deps.AgentRefusalSchema.safeParse(JSON.parse(text));
      if (parsed.success) refusal = parsed.data;
    } catch {
      // Not JSON: reported by status alone below.
    }
    return fail(
      refusal === null
        ? `/api/agent answered ${response.status} without a run`
        : `/api/agent answered ${response.status} ${refusal.error}: ${refusal.message}`,
    );
  }

  const events = [];
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  for (const [index, line] of lines.entries()) {
    let raw;
    try {
      raw = JSON.parse(line);
    } catch {
      return fail(`line ${index + 1} of the stream is not JSON`);
    }
    const parsed = deps.AgentEventSchema.safeParse(raw);
    if (!parsed.success) {
      return fail(
        `line ${index + 1} of the stream is not an AgentEvent:\n${z.prettifyError(parsed.error)}`,
      );
    }
    events.push(parsed.data);
  }
  if (events.length === 0) return fail("the stream held no event");

  const error = events.find((event) => event.type === "run-error");
  if (error !== undefined) {
    return fail(`the run ended in run-error: ${error.message}\n${runSummary(events)}`);
  }
  const gate = events.find((event) => event.type === "gate-result");
  if (gate !== undefined && gate.verdict === "refuse") {
    return fail(`the gate refused the prompt:\n${failingChecks(gate.checks)}`);
  }
  const verdict = events.find((event) => event.type === "eval-result");
  if (verdict === undefined) return fail(`the run has no eval-result\n${runSummary(events)}`);
  if (verdict.verdict !== "verified") {
    return fail(
      `the evaluator's verdict is ${verdict.verdict}:\n${failingChecks(verdict.checks)}\n${runSummary(events)}`,
    );
  }

  const [first, ...rest] = events;
  if (first.type !== "run-start") return fail(`the first event is ${first.type}, not run-start`);
  // The endpoint takes only a prompt, so it cannot know the query id, and the file is a replay.
  // Everything else is written as it arrived.
  return {
    ok: true,
    model: deps.registry.config.model.id,
    events: [{ ...first, mode: "replay", queryId: query.id }, ...rest],
  };
}

/**
 * Records the MCP query: one JSON-RPC `tools/call` to `/api/mcp` and four events, every number
 * measured here. No model runs, so `model` is null and the run has no steps.
 */
async function recordMcp(query, deps, io) {
  if (query.mcp === undefined) return fail(`query '${query.id}' has no MCP call in the config`);
  const { tool, input } = query.mcp;
  const callId = "c1";
  const t0 = io.now();
  const events = [
    {
      seq: 0,
      atMs: 0,
      type: "run-start",
      runId: io.newRunId(),
      mode: "replay",
      source: "mcp",
      prompt: query.prompt,
      queryId: query.id,
    },
  ];
  const sentAt = io.now();
  events.push({
    seq: 1,
    atMs: ms(sentAt - t0),
    type: "tool-call",
    callId,
    step: null,
    tool,
    input,
  });
  const reached = await reach(io, `${TARGET}/api/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": MCP_PROTOCOL,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: tool, arguments: input },
    }),
  });
  if (!reached.ok) return reached;
  const { response } = reached;
  const text = await response.text();
  const answeredAt = io.now();
  if (!response.ok) return fail(`/api/mcp answered ${response.status}`);

  // The SDK answers a POST as one server-sent event holding the JSON-RPC response, or as JSON.
  const data = text.split("\n").find((line) => line.startsWith("data: "));
  let raw;
  try {
    raw = JSON.parse(data === undefined ? text : data.slice("data: ".length));
  } catch {
    return fail("/api/mcp's answer is not JSON-RPC");
  }
  const answer = RpcAnswerSchema.safeParse(raw);
  if (!answer.success) {
    return fail(`/api/mcp's answer is not JSON-RPC:\n${z.prettifyError(answer.error)}`);
  }
  if (answer.data.error !== undefined || answer.data.result === undefined) {
    return fail(`/api/mcp answered a JSON-RPC error: ${answer.data.error?.message ?? "no result"}`);
  }
  // A call that answered an error is not written, because the featured runs must be ones that
  // worked.
  const body = answer.data.result.content.find((item) => item.type === "text")?.text;
  if (answer.data.result.isError === true || body === undefined) {
    return fail(`${tool} answered an error over MCP${body === undefined ? "" : `: ${body}`}`);
  }
  // The text is a first line naming the tool and its summary, then the output as JSON.
  const newline = body.indexOf("\n");
  let output;
  try {
    output = JSON.parse(body.slice(newline + 1));
  } catch {
    return fail(`${tool}'s MCP answer holds no JSON output`);
  }
  const facts = deps.resultFacts(tool, output);
  if (facts === null) return fail(`${tool}'s MCP output does not parse with its schema`);
  events.push({
    seq: 2,
    atMs: ms(answeredAt - t0),
    type: "tool-result",
    callId,
    tool,
    summary: facts.summary,
    durationMs: ms(answeredAt - sentAt),
    itemCount: facts.itemCount,
    sourceIds: [...facts.sourceIds],
  });
  const totalMs = ms(io.now() - t0);
  events.push({
    seq: 3,
    atMs: totalMs,
    type: "run-finish",
    usage: { inputTokens: null, outputTokens: null, steps: 0, finishReason: null },
    totalMs,
  });
  return { ok: true, model: null, events };
}

/**
 * Records one featured query and returns the trace, or why there is none. It writes nothing.
 *
 * @returns {Promise<{ ok: true, trace: unknown } | { ok: false, message: string }>}
 */
export async function recordQuery(query, deps, io) {
  const run =
    query.source === "mcp" ? await recordMcp(query, deps, io) : await recordWeb(query, deps, io);
  if (!run.ok) return run;
  const envelope = {
    queryId: query.id,
    recordedAt: isoDay(io.today()),
    model: run.model,
    prompt: query.prompt,
    events: run.events,
  };
  const parsed = deps.TraceSchema.safeParse(envelope);
  if (!parsed.success) {
    return fail(`the run is not a valid trace:\n${z.prettifyError(parsed.error)}`);
  }
  const problems = deps.traceProblems(parsed.data, deps.registry);
  if (problems.length > 0) {
    return fail(
      `the trace fails its checks (registry, plain text):\n${problems.map((p) => `  ${p}`).join("\n")}`,
    );
  }
  return { ok: true, trace: parsed.data };
}

/**
 * Runs the project's formatter over a trace's text through stdin, so nothing reaches the disk until
 * it worked. A formatter that does not start, exits non-zero or prints nothing is a failure.
 *
 * @param {string} file the path the text will be written to
 * @param {string} text
 * @param {(args: readonly string[], input: string) => { error?: Error, status: number | null, stdout: string, stderr: string }} spawn
 *   runs the formatter with those arguments and that stdin, as `spawnSync` does
 * @returns {{ ok: true, text: string } | { ok: false, message: string }}
 */
export function formatTrace(file, text, spawn) {
  const result = spawn(["--stdin-filepath", file], text);
  if (result.error !== undefined) {
    return fail(`the formatter did not run: ${result.error.message}`);
  }
  if (result.status !== 0) {
    return fail(`the formatter exited ${result.status}:\n${result.stderr.trimEnd()}`);
  }
  if (result.stdout.trim() === "") return fail("the formatter printed nothing");
  return { ok: true, text: result.stdout };
}

/**
 * Records one query and writes `<dir>/<queryId>.json` only if it worked and was formatted. A failure
 * writes nothing and the old file stays.
 */
export async function recordAndWrite(query, deps, io) {
  const result = await recordQuery(query, deps, io);
  if (!result.ok) return result;
  const file = path.join(io.dir, `${query.id}.json`);
  const formatted = io.format(file, traceText(result.trace));
  if (!formatted.ok) {
    return fail(
      `traces/${query.id}.json was not formatted, so nothing was written: ${formatted.message}`,
    );
  }
  io.writeFile(file, formatted.text);
  return { ok: true, trace: result.trace, file };
}

/** One line about a written trace, from its own fields. */
export function describeTrace(trace) {
  const finish = trace.events.at(-1);
  const steps = trace.events.filter((event) => event.type === "step-finish").length;
  const calls = trace.events.filter((event) => event.type === "tool-call").length;
  const parts = [`${trace.events.length} events`, `${calls} call(s)`, `${steps} step(s)`];
  if (finish?.type === "run-finish") {
    parts.push(`${finish.totalMs} ms`);
    const { inputTokens, outputTokens } = finish.usage;
    if (inputTokens !== null || outputTokens !== null) {
      parts.push(`${inputTokens ?? "?"} input / ${outputTokens ?? "?"} output tokens`);
    }
  }
  return parts.join(", ");
}
