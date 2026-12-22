import { type ContactRequest, ContactResponseSchema } from "@/lib/schema";

// The only code in the browser that sends a message. It posts the form to `/api/contact`, where the
// server chooses the recipient and enforces the limits.

export const CONTACT_PATH = "/api/contact";

// The path to post to, or null for a mock that sends nothing.
export type ContactTarget = string | null;

// `sent` is true only for a 2xx whose body says `sent`. Anything else counts as not sent, with a
// message that says why.
export type ContactOutcome = { readonly sent: boolean; readonly message: string };

export type EndpointWords = {
  // The mock's answer.
  readonly mock: string;
  // Shown when the server gives no readable message.
  readonly noReason: string;
};

export type PostOptions = {
  // Null for the mock.
  readonly endpoint: string | null;
  readonly words: EndpointWords;
  readonly fetch?: typeof fetch;
  // Defaults to `CONTACT_POST_TIMEOUT_MS`.
  readonly timeoutMs?: number;
};

// Longer than the server's own waits together (BotID 5 s, the provider 10 s), so a working server
// always answers first. A server that answers after the deadline may still have sent the message.
export const CONTACT_POST_TIMEOUT_MS = 20_000;

// The longest `tool-error.message` the event schema accepts.
const MESSAGE_MAX = 300;

function clip(text: string, fallback: string): string {
  const trimmed = text.trim();
  return trimmed.length === 0 ? fallback : trimmed.slice(0, MESSAGE_MAX);
}

// A send that threw: not sent, in the error's own words when it has any.
export function failureOf(error: unknown, noReason: string): ContactOutcome {
  const reason = error instanceof Error ? error.message : "";
  return { sent: false, message: clip(reason, noReason) };
}

export async function postContact(
  request: ContactRequest,
  options: PostOptions,
): Promise<ContactOutcome> {
  const { endpoint, words } = options;
  if (endpoint === null) return { sent: false, message: words.mock };
  const send = options.fetch ?? fetch;
  let response: Response;
  try {
    response = await send(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
      // The signal also bounds reading the body below.
      signal: AbortSignal.timeout(options.timeoutMs ?? CONTACT_POST_TIMEOUT_MS),
    });
  } catch (error) {
    return failureOf(error, words.noReason);
  }
  const body: unknown = await response.json().catch(() => null);
  const parsed = ContactResponseSchema.safeParse(body);
  if (!parsed.success) {
    return { sent: false, message: `${words.noReason} (HTTP ${response.status}).` };
  }
  return {
    sent: response.ok && parsed.data.state === "sent",
    message: clip(parsed.data.message, words.noReason),
  };
}

export function sendTo(
  target: ContactTarget,
  options: { readonly words: EndpointWords; readonly fetch?: typeof fetch },
): (request: ContactRequest) => Promise<ContactOutcome> {
  return (request) =>
    postContact(request, {
      endpoint: target,
      words: options.words,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
}
