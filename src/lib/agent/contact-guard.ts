// The request checks of `POST /api/contact`. The endpoint is public, so it accepts only a request
// from this site's own page:
//
// - `Origin` must be this request's own host. Browsers always send it on a `fetch` POST and a page
//   on another site cannot forge it. A client that can is not a browser, and BotID refuses those.
// - `Sec-Fetch-Site`, when present, must be `same-origin`.
// - `Content-Type` must be `application/json`, which a cross-site page cannot send without a
//   preflight this route never answers.

import { CONTACT_EMAIL_MAX, CONTACT_MESSAGE_MAX, CONTACT_NAME_MAX } from "@/lib/schema";
import { isJson } from "./request-guard";

export type ContactRefusal = {
  readonly status: 403 | 415;
  readonly field: "origin" | "sec-fetch-site" | "content-type";
};

// Every UTF-16 code unit of the three visitor fields written as a six-byte `\uXXXX` escape, plus
// room for the keys, the intent and whitespace. The route reads the body through `readCappedBody`
// with this cap, never with `request.json()`, which would hold a body of any size in memory.
export const CONTACT_BODY_MAX_BYTES =
  (CONTACT_NAME_MAX + CONTACT_EMAIL_MAX + CONTACT_MESSAGE_MAX) * 6 + 256;

function hostOf(value: string | null): string | null {
  const host = value?.split(",")[0]?.trim().toLowerCase();
  return host === undefined || host === "" ? null : host;
}

export { BOT_CHECK_TIMEOUT_MS, type BotVerdict, botVerdict, withDeadline } from "./bot-check";

/** Null when the body may be read; otherwise which check failed. */
export function checkContactRequest(request: Request): ContactRefusal | null {
  const own = new Set<string>();
  for (const host of [
    hostOf(request.headers.get("host")),
    hostOf(request.headers.get("x-forwarded-host")),
  ]) {
    if (host !== null) {
      own.add(`https://${host}`);
      own.add(`http://${host}`);
    }
  }
  const origin = request.headers.get("origin")?.trim().toLowerCase();
  if (origin === undefined || !own.has(origin)) return { status: 403, field: "origin" };

  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site.trim().toLowerCase() !== "same-origin") {
    return { status: 403, field: "sec-fetch-site" };
  }

  if (!isJson(request.headers.get("content-type"))) return { status: 415, field: "content-type" };
  return null;
}
