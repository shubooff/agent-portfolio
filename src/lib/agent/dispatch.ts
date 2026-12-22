import "server-only";
import { Resend } from "resend";
import * as z from "zod";
import { env } from "@/env";
import {
  type ContactRequest,
  ContactRequestSchema,
  type ContactResponse,
  ContactResponseSchema,
  type DraftIntent,
} from "@/lib/schema";
import { logInfo } from "./log";

// The only function that sends anything; `src/app/api/contact/route.ts` is its one caller.
//
// The recipient is `env.CONTACT_TO` and nothing else. There is no recipient parameter, and
// `ContactRequestSchema` is strict, so a body carrying `to` is refused.
//
// The Resend client's base URL and user agent are passed in, because the client would otherwise
// read both from the environment, and a changed base URL would send the key elsewhere.

// Resend's test sender needs no verified domain, but it delivers only to the Resend account's own
// address.
const TEST_SENDER = "onboarding@resend.dev";
const RESEND_BASE_URL = "https://api.resend.com";
const USER_AGENT = "agent-portfolio-contact";
const SEND_TIMEOUT_MS = 10_000;

const SUBJECT_OF: Readonly<Record<DraftIntent, string>> = {
  role: "about a role",
  project: "about a project",
  question: "with a question",
  other: "about something else",
};

export type DispatchOutcome = "sent" | "mocked" | "invalid" | "not-configured" | "provider";

export type DispatchResult = {
  readonly outcome: DispatchOutcome;
  readonly response: ContactResponse;
};

const MESSAGES = {
  sent: "The message was sent.",
  mockedOff:
    "Mock: no message was sent, because sending is switched off on this server. The form and the server's checks ran for real.",
  mockedNoKey:
    "Mock: no message was sent, because this server has no mail provider key. The form and the server's checks ran for real.",
  notConfigured: "Contact is not configured on this server, so nothing was sent.",
  refused: "The mail provider refused the message. Nothing was sent.",
  unconfirmed: "The mail provider did not confirm the message, so it may not have been sent.",
} as const;

function result(outcome: DispatchOutcome, state: ContactResponse["state"], message: string) {
  return { outcome, response: ContactResponseSchema.parse({ state, message }) };
}

// Field names the answer and the log line may repeat. An unknown key is the visitor's own text, and
// one holding a line break could forge a log line, so anything else is reported as `body`.
const FIELD_NAME = /^[A-Za-z0-9_]{1,40}$/;

/** The field a failed parse names: the path of its first issue, or the first unknown key. */
export function fieldOf(error: z.ZodError): string {
  const issue = error.issues[0];
  if (issue === undefined) return "body";
  const keys = "keys" in issue ? issue.keys : [];
  const segments = issue.path.length > 0 ? issue.path.map(String) : keys.slice(0, 1);
  if (segments.length === 0 || !segments.every((segment) => FIELD_NAME.test(segment))) {
    return "body";
  }
  return segments.join(".").slice(0, 40);
}

// The recipient and the key, or why there is none. The address is validated again here, where it is
// used. A note names a variable and never its value or the parse error.
type Config =
  | {
      readonly ok: true;
      readonly to: string;
      readonly key: string | undefined;
      readonly send: boolean;
    }
  | { readonly ok: false; readonly note: string };

function contactConfig(): Config {
  let to: string | undefined;
  let key: string | undefined;
  let send: boolean;
  let debug: boolean;
  try {
    to = env.CONTACT_TO;
    key = env.RESEND_API_KEY;
    // Previews run code nobody has reviewed yet, so they never send.
    send = env.CONTACT_SEND === "on" && env.VERCEL_ENV !== "preview";
    debug = env.RESEND_DEBUG !== undefined;
  } catch {
    return { ok: false, note: "the server environment does not parse" };
  }
  // While RESEND_DEBUG is set, the client logs whole provider errors, which can quote addresses. It
  // cannot be turned off through the constructor, so no client is built.
  if (debug) return { ok: false, note: "RESEND_DEBUG is set" };
  if (to === undefined) return { ok: false, note: "CONTACT_TO is not set" };
  if (!z.email().safeParse(to).success) return { ok: false, note: "CONTACT_TO is not an address" };
  return { ok: true, to, key, send };
}

/** Whether a valid request would be sent rather than mocked or refused. */
export function sendsMail(): boolean {
  const config = contactConfig();
  return config.ok && config.send && config.key !== undefined;
}

/**
 * The mail as its recipient reads it, in plain text. The visitor's text sits between two marked
 * lines that carry the request id. The visitor never sees that id, so a message cannot close the
 * block early and add lines that read as this site's own.
 */
function bodyOf(request: ContactRequest, requestId: string): string {
  const lines = [
    "A visitor sent this from the contact card of the portfolio site.",
    "Everything between the two marked lines is the visitor's own text, unverified.",
    "Replying goes to the address the visitor typed (Reply-To), which is not verified either.",
  ];
  if (request.intent !== null) lines.push(`Intent: ${SUBJECT_OF[request.intent]}`);
  lines.push(
    "",
    `----- the visitor's text, ${requestId} -----`,
    `Name: ${request.name}`,
    "",
    request.message,
    `----- end of the visitor's text, ${requestId} -----`,
  );
  return lines.join("\n");
}

// The provider's error message is never logged, because it can quote the recipient. Its name is
// logged only when it has the shape Resend documents.
const PROVIDER_NAME = /^[a-z_]{1,64}$/;

function providerNote(error: { readonly name?: unknown; readonly statusCode?: unknown }): string {
  const name =
    typeof error.name === "string" && PROVIDER_NAME.test(error.name) ? error.name : "unnamed";
  const status = typeof error.statusCode === "number" ? ` status ${String(error.statusCode)}` : "";
  return `provider ${name}${status}`;
}

/**
 * Validates the request, then sends it, or answers the labelled mock while `CONTACT_SEND` is off,
 * on a preview, or without a key. Never throws. The log line never holds the message, the name or the visitor's
 * address.
 */
export async function dispatchContact(
  input: unknown,
  meta: { readonly requestId: string },
): Promise<DispatchResult> {
  const started = performance.now();
  const log = (outcome: DispatchOutcome, note?: string): void => {
    const ms = String(Math.round(performance.now() - started));
    logInfo(
      "contact",
      `${meta.requestId} ${outcome} ${ms}ms${note === undefined ? "" : ` (${note})`}`,
    );
  };

  const parsed = ContactRequestSchema.safeParse(input);
  if (!parsed.success) {
    const field = fieldOf(parsed.error);
    log("invalid", field);
    return result("invalid", "refused", `The ${field} field is not valid. Nothing was sent.`);
  }

  const config = contactConfig();
  if (!config.ok) {
    log("not-configured", config.note);
    return result("not-configured", "refused", MESSAGES.notConfigured);
  }
  if (!config.send) {
    log("mocked", "sending is off");
    return result("mocked", "mocked", MESSAGES.mockedOff);
  }
  if (config.key === undefined) {
    log("mocked", "no provider key");
    return result("mocked", "mocked", MESSAGES.mockedNoKey);
  }

  const request = parsed.data;
  try {
    const client = new Resend(config.key, { baseUrl: RESEND_BASE_URL, userAgent: USER_AGENT });
    const sent = await client.emails.send(
      {
        from: TEST_SENDER,
        to: config.to,
        replyTo: request.email,
        subject: `Portfolio contact ${SUBJECT_OF[request.intent ?? "other"]}`,
        text: bodyOf(request, meta.requestId),
      },
      { signal: AbortSignal.timeout(SEND_TIMEOUT_MS) },
    );
    if (sent.error !== null) {
      log("provider", providerNote(sent.error));
      // Without a status there was no answer, for example after a timeout, and the message may still
      // have been accepted.
      const answered = sent.error.statusCode !== null;
      return result("provider", "refused", answered ? MESSAGES.refused : MESSAGES.unconfirmed);
    }
    // No error is not proof of a send: only an answer with the message's id counts.
    if (sent.data === null || typeof sent.data.id !== "string" || sent.data.id === "") {
      log("provider", "no data and no error");
      return result("provider", "refused", MESSAGES.unconfirmed);
    }
    log("sent");
    return result("sent", "sent", MESSAGES.sent);
  } catch {
    // The client reports a failed request as an `error`, so a throw is unexpected. What was thrown
    // is not logged, because it could quote the message.
    log("provider", "the client threw");
    return result("provider", "refused", MESSAGES.unconfirmed);
  }
}
