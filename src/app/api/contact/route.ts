import { checkBotId } from "botid/server";
import { env, isLocalDevelopment } from "@/env";
import {
  BOT_CHECK_TIMEOUT_MS,
  botVerdict,
  checkContactRequest,
  CONTACT_BODY_MAX_BYTES,
  withDeadline,
} from "@/lib/agent/contact-guard";
import { type ContactLimit, countContact } from "@/lib/agent/contact-limit";
import { type DispatchOutcome, dispatchContact, fieldOf, sendsMail } from "@/lib/agent/dispatch";
import { logError, logInfo } from "@/lib/agent/log";
import { readCappedBody } from "@/lib/agent/request-guard";
import { methodNotAllowed, NO_STORE_HEADERS } from "@/lib/agent/route-headers";
import { ContactRequestSchema, type ContactResponse, ContactResponseSchema } from "@/lib/schema";

// POST /api/contact: the only path that can send anything, and the only caller of
// `dispatchContact()`.
//
// Security, in order: BotID before anything of the request is read, a same-origin JSON request with
// a capped body, a strict schema, a limit on how many messages are sent, and a recipient that comes
// only from server configuration.
//
// The route must stay listed in `initBotId()` in src/instrumentation-client.ts, or `checkBotId()`
// reports every visitor as a bot.

export const runtime = "nodejs";

const COMMON = NO_STORE_HEADERS;

function answer(body: ContactResponse, status: number): Response {
  return new Response(JSON.stringify(ContactResponseSchema.parse(body)), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...COMMON },
  });
}

function refuse(message: string, status: number): Response {
  return answer({ state: "refused", message }, status);
}

function refuseLimited(limit: Extract<ContactLimit, { ok: false }>): Response {
  const response =
    limit.reason === "limited"
      ? refuse("Too many messages were sent from here. Please try again later.", 429)
      : refuse(LIMIT_DOWN, 503);
  response.headers.set("Retry-After", String(limit.retryAfterSec));
  return response;
}

const STATUS_OF: Readonly<Record<DispatchOutcome, number>> = {
  sent: 200,
  mocked: 200,
  invalid: 400,
  provider: 502,
  "not-configured": 503,
};

const BOT_CHECK_DOWN = "The bot check could not run, so nothing was sent.";
const LIMIT_DOWN = "The message limit could not be checked, so nothing was sent.";
const NOT_CONFIGURED = "Contact is not configured on this server, so nothing was sent.";
const WRONG_PAGE = "Contact is sent from this site's own page only. Nothing was sent.";

export async function POST(request: Request): Promise<Response> {
  const requestId = crypto.randomUUID().slice(0, 8);

  // BotID skips its check only on a known-local development server, as this server's own guard
  // decides. Everywhere else it fails closed. An environment that does not parse counts as not
  // configured.
  let local: boolean;
  let botIdOverridden: boolean;
  try {
    local = isLocalDevelopment(env);
    botIdOverridden = env.OVERRIDE_BOTID_SERVER_URL !== undefined;
  } catch {
    logInfo("api/contact", `${requestId} not-configured (the server environment does not parse)`);
    return refuse(NOT_CONFIGURED, 503);
  }
  if (botIdOverridden) {
    // Security: `botid/server` would send the deployment's OIDC token to the URL this variable
    // names.
    logInfo("api/contact", `${requestId} bot check refused: OVERRIDE_BOTID_SERVER_URL is set`);
    return refuse(BOT_CHECK_DOWN, 503);
  }

  // Off Vercel a production server has no OIDC token and the check throws, so this fails closed.
  //
  // Only `isBot: false` with `isHuman: true` counts as human. `botid` does not check the status of
  // Vercel's reply, so an error body reads as `{ isHuman: true }` with no `isBot`.
  let verdict: ReturnType<typeof botVerdict>;
  try {
    // A check that misses its deadline is refused like one that failed.
    verdict = botVerdict(
      await withDeadline(
        checkBotId({ developmentOptions: { isDevelopment: local } }),
        BOT_CHECK_TIMEOUT_MS,
      ),
    );
  } catch (cause) {
    logError("api/contact", `${requestId} the bot check could not run`, cause);
    return refuse(BOT_CHECK_DOWN, 503);
  }
  if (verdict === "bot") {
    logInfo("api/contact", `${requestId} refused: a bot`);
    return refuse("Access denied. Nothing was sent.", 403);
  }
  if (verdict !== "human") {
    logInfo("api/contact", `${requestId} the bot check could not run (no usable verdict)`);
    return refuse(BOT_CHECK_DOWN, 503);
  }

  const refused = checkContactRequest(request);
  if (refused !== null) {
    logInfo("api/contact", `${requestId} refused: the request's ${refused.field} is not allowed`);
    await request.body?.cancel().catch(() => {});
    return refuse(
      refused.field === "content-type"
        ? "The body must be application/json. Nothing was sent."
        : WRONG_PAGE,
      refused.status,
    );
  }

  const body = await readCappedBody(request, CONTACT_BODY_MAX_BYTES);
  if (!body.ok) {
    logInfo("api/contact", `${requestId} refused: the body is over the cap`);
    return refuse("The body is larger than any contact message can be. Nothing was sent.", 413);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(body.text);
  } catch {
    logInfo("api/contact", `${requestId} refused: the body is not JSON`);
    return refuse("The body is not JSON. Nothing was sent.", 400);
  }
  // Strict: a body carrying `to`, or anything else that is not a form field, never reaches the
  // sender.
  const parsed = ContactRequestSchema.safeParse(raw);
  if (!parsed.success) {
    const field = fieldOf(parsed.error);
    logInfo("api/contact", `${requestId} invalid (${field})`);
    return refuse(`The ${field} field is not valid. Nothing was sent.`, 400);
  }

  // Only a request that would really send is counted, so the mock needs no store.
  if (sendsMail()) {
    let limit: ContactLimit;
    try {
      limit = await countContact(request);
    } catch (cause) {
      logError("api/contact", `${requestId} the message limit could not be checked`, cause);
      return refuse(LIMIT_DOWN, 503);
    }
    if (!limit.ok) {
      logInfo("api/contact", `${requestId} refused: the message limit is ${limit.reason}`);
      return refuseLimited(limit);
    }
  }

  const result = await dispatchContact(parsed.data, { requestId });
  return answer(result.response, STATUS_OF[result.outcome]);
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
