// All server-side logging, in one file so that what may be logged can be reviewed in one place.
//
// Never log a contact message, a visitor's e-mail address, a prompt or a provider's response text.
//
// Never log an error object. A provider's `APICallError` carries the system prompt, the visitor's
// question, the response body and every header, and its message can quote the request. `cause` is
// reduced to its name, HTTP status and request id, each checked against a narrow pattern.

import { field, requestIdOf, statusOf } from "./errors";

const NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

/** What may be logged of an error: its name, status and request id, and never its message. */
export function describeError(cause: unknown): string {
  const raw = field(cause, "name");
  const name = typeof raw === "string" && NAME.test(raw) ? raw : typeof cause;
  const parts = [name];
  const status = statusOf(cause);
  if (status !== undefined) parts.push(`status ${String(status)}`);
  const id = requestIdOf(cause);
  if (id !== undefined) parts.push(`request ${id}`);
  const last = field(cause, "lastError");
  const lastName = field(last, "name");
  if (typeof lastName === "string" && NAME.test(lastName)) parts.push(`last ${lastName}`);
  return parts.join(" · ");
}

export function logInfo(scope: string, note: string): void {
  console.log(`[${scope}] ${note}`);
}

export function logError(scope: string, note: string, cause?: unknown): void {
  if (cause === undefined) console.error(`[${scope}] ${note}`);
  else console.error(`[${scope}] ${note} (${describeError(cause)})`);
}
