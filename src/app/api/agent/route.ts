import { isStepCount, streamText } from "ai";
import { checkBotId } from "botid/server";
import { env, EnvError, isLocalDevelopment, liveHost } from "@/env";
import { BOT_CHECK_TIMEOUT_MS, botVerdict, withDeadline } from "@/lib/agent/bot-check";
import { createEvaluate } from "@/lib/agent/evaluator";
import { gate } from "@/lib/agent/gate";
import { createRunLedger } from "@/lib/agent/ledger";
import { createEmitter, runAdapter, safeErrorMessage } from "@/lib/agent/live-adapter";
import { checkLimits, type LimitVerdict, settleAfterResponse } from "@/lib/agent/limits";
import type { AdapterOutcome, AdapterStreamPart } from "@/lib/agent/live-adapter";
import { liveTools } from "@/lib/agent/live-tools";
import { logError, logInfo } from "@/lib/agent/log";
import { liveModel } from "@/lib/agent/provider";
import { checkLiveRequest, clientKey, readCappedBody } from "@/lib/agent/request-guard";
import { methodNotAllowed, NO_STORE_HEADERS } from "@/lib/agent/route-headers";
import { systemPrompt } from "@/lib/agent/prompt";
import { createUsageMeter, type UsageMeter } from "@/lib/agent/usage-meter";
import { registry } from "@/lib/content/registry";
import { AgentRefusalSchema, AgentRequestSchema, type AgentEvent } from "@/lib/schema";

// POST /api/agent: one question, answered as newline-delimited JSON with one `AgentEvent` per line.
//
// Security: nothing reachable from this file may import a mail sender. `draft_contact` only drafts,
// and only POST /api/contact sends (tests/unit/send-isolation.test.ts checks the imports).
//
// The order of the checks matters: the live switch and the host guard read only the environment,
// then BotID, the headers and the capped body, the shared limits, and last the gate and the model.
// A refused request costs no tokens, and one refused before the limits costs no store call.
//
// The route must stay listed in `initBotId()` in src/instrumentation-client.ts, or `checkBotId()`
// reports every visitor as a bot.

export const runtime = "nodejs";
export const maxDuration = 60;

// On every response: never cached, and never sniffed as another content type.
const COMMON = NO_STORE_HEADERS;

function refuse(
  body: unknown,
  status: number,
  extra: Readonly<Record<string, string>> = {},
): Response {
  return new Response(JSON.stringify(AgentRefusalSchema.parse(body)), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...COMMON, ...extra },
  });
}

// Passes the model's stream through unchanged while the meter works out what the run is charged.
async function* metered(
  stream: AsyncIterable<AdapterStreamPart>,
  meter: UsageMeter,
): AsyncGenerator<AdapterStreamPart> {
  for await (const part of stream) {
    meter.observe(part);
    yield part;
  }
}

// The run's one log line. A run stopped by either side reads `aborted`, whatever the adapter saw.
function runLine(
  runId: string,
  outcome: AdapterOutcome | null,
  stoppedBy: "request" | "reader" | null,
  charged: number,
  signalFired: boolean,
): string {
  const step = outcome?.step ?? 0;
  const end =
    stoppedBy !== null && outcome?.end !== "finished"
      ? `aborted by the ${stoppedBy} (request signal ${signalFired ? "fired" : "not fired"})`
      : (outcome?.end ?? "failed");
  return `run ${runId} ${end} at step ${String(step)}, charged ${String(charged)} output tokens`;
}

const LIVE_OFF = { error: "live-off", message: "Live mode is off. The chips play recorded runs." };
const BOT_CHECK_DOWN = {
  error: "live-off",
  message: "Live mode is off: the bot check could not run.",
};
const LIMITS_DOWN = {
  error: "live-off",
  message: "Live mode is off: the limits could not be checked.",
};
const RESTING = {
  error: "resting",
  message: "Live mode is resting until tomorrow (UTC). The chips still play recorded runs.",
};

async function live(request: Request): Promise<Response> {
  if (env.LIVE_AGENT !== "on") return refuse(LIVE_OFF, 503);
  // An allow-list that fails closed. A live run happens only on a known-local development server,
  // or on a Vercel production deployment with the shared store and the daily budget configured.
  // Anything else is refused, whatever the switch says.
  const host = liveHost(env);
  if (host.kind === "off") {
    logInfo("api/agent", `live run refused by the deployed guard (${host.reason})`);
    return refuse(LIVE_OFF, 503);
  }
  const where = host.kind;
  const apiKey = env.ANTHROPIC_API_KEY;
  if (apiKey === undefined) {
    return refuse({ error: "live-off", message: "Live mode is off: there is no model key." }, 503);
  }
  // Security: `botid/server` would send the deployment's OIDC token to the URL this variable names.
  if (env.OVERRIDE_BOTID_SERVER_URL !== undefined) {
    logInfo("api/agent", "bot check refused: OVERRIDE_BOTID_SERVER_URL is set");
    return refuse(BOT_CHECK_DOWN, 503);
  }

  // BotID, before anything of the request is read. A check that throws or times out is refused, and
  // only `isBot: false` with `isHuman: true` counts as human.
  let verdict: ReturnType<typeof botVerdict>;
  try {
    verdict = botVerdict(
      await withDeadline(
        checkBotId({ developmentOptions: { isDevelopment: isLocalDevelopment(env) } }),
        BOT_CHECK_TIMEOUT_MS,
      ),
    );
  } catch (cause) {
    logError("api/agent", "the bot check could not run", cause);
    return refuse(BOT_CHECK_DOWN, 503);
  }
  if (verdict === "bot") {
    logInfo("api/agent", "live run refused: a bot");
    await request.body?.cancel().catch(() => {});
    return refuse({ error: "bad-request", field: "bot", message: "Access denied." }, 403);
  }
  if (verdict !== "human") {
    logInfo("api/agent", "the bot check could not run (no usable verdict)");
    return refuse(BOT_CHECK_DOWN, 503);
  }

  // Security: only a JSON request from this site's own page, or from a loopback host when local.
  const refused = checkLiveRequest(request, where);
  if (refused !== null) {
    logInfo("api/agent", `live run refused: the request's ${refused.field} is not allowed`);
    return refuse(
      { error: "bad-request", field: refused.field, message: refused.message },
      refused.status,
    );
  }

  // Security: never reads more than the largest valid body, chunked or not.
  const body = await readCappedBody(request);
  if (!body.ok) {
    const { status, field, message } = body.refusal;
    return refuse({ error: "bad-request", field, message }, status);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(body.text);
  } catch {
    return refuse({ error: "bad-json", message: "The body is not JSON." }, 400);
  }
  const parsed = AgentRequestSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.join(".") ?? "";
    // An unknown key names itself (the schema is strict). A bad value names its field.
    const keys = issue !== undefined && "keys" in issue ? issue.keys : [];
    const field = (path.length > 0 ? path : (keys[0] ?? "body")).slice(0, 40);
    return refuse({ error: "bad-request", field, message: "The body must be { prompt }." }, 400);
  }

  // The shared limits, last before any run. The key is the client address set by Vercel's edge. A
  // request without a usable address, or a store that does not answer, is refused and never let
  // through.
  const ip = clientKey(request, where);
  if (ip === null) {
    logInfo("api/agent", "live run refused: the client address is unknown");
    return refuse(LIMITS_DOWN, 503);
  }
  let limit: LimitVerdict;
  try {
    limit = await checkLimits({ ip });
  } catch (cause) {
    logError("api/agent", "the limits could not be checked", cause);
    return refuse(LIMITS_DOWN, 503);
  }
  if (!limit.ok) {
    if (limit.reason === "daily-budget") {
      // A spent budget is not the visitor's fault, so it is not an error status. The ask box says
      // live mode is resting.
      logInfo("api/agent", "live run refused: the daily budget is spent");
      return refuse(RESTING, 200);
    }
    logInfo("api/agent", `live run refused: the ${limit.reason} limit`);
    const when = limit.reason === "per-ip" ? "in a few minutes" : "tomorrow (UTC)";
    return refuse(
      {
        error: "rate-limited",
        message: `Too many live questions from here. Try again ${when}.`,
      },
      429,
      { "Retry-After": String(limit.retryAfterSec) },
    );
  }

  const config = registry.config;
  const prompt = parsed.data.prompt;
  const trimmed = prompt.trim();
  const runId = crypto.randomUUID();
  const encoder = new TextEncoder();

  // The run holds its budget reservation from here. `after()` gives back what was not spent once
  // the response has finished, even if the visitor left, so the response never waits on the store.
  let ended: (spent: number) => void = () => {};
  const spent = new Promise<number>((resolve) => {
    ended = resolve;
  });
  settleAfterResponse(limit.reservation, spent);

  // Either side can stop a run: the request's abort signal (on Vercel only where the function
  // supports cancellation) or the response stream's `cancel()`. Whichever comes first aborts the
  // model call, so a visitor who left does not keep a paid stream open.
  const stop = new AbortController();
  let stoppedBy: "request" | "reader" | null = null;
  const stopFrom = (side: "request" | "reader", reason: unknown): void => {
    if (stoppedBy !== null) return;
    stoppedBy = side;
    stop.abort(reason);
  };
  const onRequestAbort = (): void => stopFrom("request", request.signal.reason);
  if (request.signal.aborted) onRequestAbort();
  else request.signal.addEventListener("abort", onRequestAbort, { once: true });
  // `enqueue` throws on a cancelled stream, and the run must still reach the code that counts what
  // it spent.
  let readerGone = false;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      // Null until the model is called: a run the gate refuses has spent nothing and gives its
      // whole reservation back.
      let meter: UsageMeter | null = null;
      let outcome: AdapterOutcome | null = null;
      const write = (event: AgentEvent): void => {
        if (readerGone) return;
        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      };
      const emitter = createEmitter({ write });
      try {
        emitter.emit({
          type: "run-start",
          runId,
          mode: "live",
          source: "web",
          prompt,
          queryId: null,
        });

        // Four deterministic checks before any model call. This is a filter, not a security
        // control.
        const screened = gate(prompt, { maxPromptChars: config.model.maxPromptChars });
        emitter.emit({ type: "gate-result", verdict: screened.verdict, checks: screened.checks });
        if (screened.verdict === "refuse") {
          // A refused run ends here and the model is never called. The log never holds the prompt.
          const failed = screened.checks.filter((check) => !check.pass).map((check) => check.name);
          logInfo("api/agent", `run ${runId} refused by the gate: ${failed.join(", ")}`);
          emitter.emit({
            type: "run-finish",
            usage: { inputTokens: null, outputTokens: null, steps: 0, finishReason: null },
            totalMs: emitter.atMs(),
          });
          return;
        }

        const ledger = createRunLedger();
        // `draft_contact` also gets the question, so a draft carries only the visitor's own words.
        const tools = liveTools(ledger, { question: trimmed });
        emitter.emit({
          type: "context-ready",
          promptChars: trimmed.length,
          toolCount: Object.keys(tools).length,
        });

        meter = createUsageMeter(config.model.maxOutputTokens);
        const result = streamText({
          // Security: always Anthropic's own URL, whatever `ANTHROPIC_BASE_URL` says.
          model: liveModel(apiKey, config.model.id),
          instructions: systemPrompt(config.identity),
          prompt: trimmed,
          tools,
          stopWhen: isStepCount(config.model.maxSteps),
          maxOutputTokens: config.model.maxOutputTokens,
          abortSignal: stop.signal,
          // Errors reach the adapter as `error` parts. This keeps the SDK from also printing the
          // provider's text.
          onError: () => {},
        });

        // This must be awaited. The adapter writes `eval-result` and `run-finish` after the model's
        // `finish` part, and closing the stream earlier would drop them.
        outcome = await runAdapter({
          stream: metered(result.stream, meter),
          emitter,
          ledger,
          evaluate: createEvaluate({
            maxSteps: config.model.maxSteps,
            maxOutputTokens: config.model.maxOutputTokens,
          }),
          offered: new Set(Object.keys(tools)),
        });
      } catch (cause) {
        logError("api/agent", `run ${runId} failed`, cause);
        if (!emitter.ended()) {
          try {
            emitter.emit({ type: "run-error", message: safeErrorMessage(cause) });
          } catch (writeCause) {
            logError("api/agent", "the response stream could not be written", writeCause);
          }
        }
      } finally {
        request.signal.removeEventListener("abort", onRequestAbort);
        // Reports what the run spent, however it ended. `close()` throws when the reader has
        // already cancelled, and that must not lose the count.
        const charged = meter === null ? 0 : meter.spent();
        ended(charged);
        // One line per run that reached the model. It never holds anything the visitor or the model
        // wrote.
        if (meter !== null)
          logInfo("api/agent", runLine(runId, outcome, stoppedBy, charged, request.signal.aborted));
        try {
          controller.close();
        } catch {
          // Already closed by a cancelled reader.
        }
      }
    },
    cancel(reason) {
      readerGone = true;
      stopFrom("reader", reason);
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", ...COMMON },
  });
}

const NOT_ANSWERED = {
  error: "live-off",
  message: "Live mode is off: the server could not take the request.",
};

// Anything thrown before a response exists, such as an environment that does not parse, is answered
// here with the route's own headers. The log names the failing fields, never their values.
export async function POST(request: Request): Promise<Response> {
  try {
    return await live(request);
  } catch (cause) {
    const note =
      cause instanceof EnvError
        ? `the server environment does not parse at ${cause.fields.join(", ")}`
        : "the request could not be answered";
    logError("api/agent", note, cause);
    return refuse(NOT_ANSWERED, 503);
  }
}

// Every other method answers 405 with `no-store` and `nosniff`. Next.js's own answers to a method
// not exported here carry neither.
export {
  methodNotAllowed as GET,
  methodNotAllowed as HEAD,
  methodNotAllowed as PUT,
  methodNotAllowed as DELETE,
  methodNotAllowed as PATCH,
  methodNotAllowed as OPTIONS,
};
