// Decides whether a request may start a live run, before its body is read. Each check stops someone
// else from spending the model key: a page on another site, another machine on the network, or a
// form or no-cors post that needs no preflight.
//
// Read the body through `readCappedBody`, never `request.json()`, which holds a body of any size in
// memory.

import { MAX_PROMPT_CHARS } from "@/lib/schema";

export type RequestRefusal = {
  readonly status: 403 | 413 | 415;
  readonly field: "host" | "origin" | "sec-fetch-site" | "content-type" | "body";
  readonly message: string;
};

// The largest body a valid request can be: every UTF-16 code unit of the prompt written as a
// six-byte `\uXXXX` escape, plus room for the keys and whitespace.
export const BODY_MAX_BYTES = MAX_PROMPT_CHARS * 6 + 64;

const TOO_LARGE: RequestRefusal = {
  status: 413,
  field: "body",
  message: "The body is larger than any prompt can be.",
};

export type BodyRead =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly refusal: RequestRefusal };

/**
 * The request's body as text, read no further than `max` bytes. A `Content-Length` over the cap is
 * refused before a byte is read. A chunked body is cancelled the moment it passes the cap, so its
 * sender cannot make the server hold more than that.
 */
export async function readCappedBody(request: Request, max = BODY_MAX_BYTES): Promise<BodyRead> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (!Number.isFinite(length) || length > max) {
      await request.body?.cancel().catch(() => {});
      return { ok: false, refusal: TOO_LARGE };
    }
  }
  if (request.body === null) return { ok: true, text: "" };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return { ok: false, refusal: TOO_LARGE };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(bytes) };
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const SAME_SITE = new Set(["same-origin", "none"]);
const LOCAL_ONLY = "The live endpoint answers only a same-origin request on this machine.";

/** The `Host` header's value, lower-cased, when it names a loopback host and nothing else. */
export function loopbackHost(host: string | null): string | null {
  if (host === null) return null;
  const value = host.trim().toLowerCase();
  // An exact match, not a parse: anything a URL parser would rewrite (a trailing dot, a
  // percent-encoded name, an IPv4 address in another notation, credentials) is refused.
  const match = /^(localhost|127\.0\.0\.1|\[::1\])(?::([1-9][0-9]{0,4}))?$/.exec(value);
  if (match === null) return null;
  const port = match[2];
  if (port !== undefined && Number(port) > 65535) return null;
  return LOOPBACK.has(match[1] ?? "") ? value : null;
}

export function isJson(contentType: string | null): boolean {
  const media = contentType?.split(";")[0]?.trim().toLowerCase();
  return media === "application/json";
}

const OWN_PAGE_ONLY = "The live endpoint answers only this site's own page.";

/**
 * Null when the request may start a live run; otherwise what to answer.
 *
 * `local` needs a loopback `Host`, so a request from the network or through a rebinding name is
 * refused. `Origin` may be absent, because the trace recorder posts from Node without one.
 *
 * `deployed` has no loopback host to ask for, so the request must come from this site's own page:
 * `Origin` must be present and match `Host`. A page on another site cannot forge it. A client that
 * can is not a browser, and BotID refuses those.
 *
 * Both need `Content-Type: application/json`, which a cross-site page cannot send without a
 * preflight this route never answers.
 */
export function checkLiveRequest(
  request: Request,
  where: "local" | "deployed" = "local",
): RequestRefusal | null {
  return where === "local" ? checkLocal(request) : checkDeployed(request);
}

function checkLocal(request: Request): RequestRefusal | null {
  const host = loopbackHost(request.headers.get("host"));
  if (host === null) return { status: 403, field: "host", message: LOCAL_ONLY };

  const origin = request.headers.get("origin");
  if (origin !== null) {
    const own = new Set([`http://${host}`, `https://${host}`]);
    if (!own.has(origin.trim().toLowerCase())) {
      return { status: 403, field: "origin", message: LOCAL_ONLY };
    }
  }
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && !SAME_SITE.has(site.trim().toLowerCase())) {
    return { status: 403, field: "sec-fetch-site", message: LOCAL_ONLY };
  }
  return checkJson(request);
}

// A host name with an optional port, and nothing a URL parser would rewrite.
const HOST_NAME = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::[1-9][0-9]{0,4})?$/;

function checkDeployed(request: Request): RequestRefusal | null {
  const host = request.headers.get("host")?.trim().toLowerCase() ?? "";
  if (!HOST_NAME.test(host)) return { status: 403, field: "host", message: OWN_PAGE_ONLY };

  const origin = request.headers.get("origin")?.trim().toLowerCase();
  if (origin !== `https://${host}`) {
    return { status: 403, field: "origin", message: OWN_PAGE_ONLY };
  }
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site.trim().toLowerCase() !== "same-origin") {
    return { status: 403, field: "sec-fetch-site", message: OWN_PAGE_ONLY };
  }
  return checkJson(request);
}

function checkJson(request: Request): RequestRefusal | null {
  if (!isJson(request.headers.get("content-type"))) {
    return { status: 415, field: "content-type", message: "The body must be application/json." };
  }
  return null;
}

// The header the per-IP limit reads on a deployment. Vercel documents that it overwrites
// `x-forwarded-for` to prevent spoofing, but not that it does the same for this header, so check on
// your deployment that a value sent by a visitor is replaced. Anything that is not exactly one
// address is refused, because a guess could put every such request in one bucket or in none.
const CLIENT_IP_HEADER = "x-vercel-forwarded-for";
const IPV4 =
  /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])$/;
const IPV6 = /^[0-9a-f:]{2,39}$/;

/**
 * The per-IP limit's key for this request, or null when the address is unknown. A local server is
 * loopback-only, so its requests share one key. An IPv6 address is cut to its /64, the block one
 * subscriber usually gets, so a visitor cannot step through their own addresses.
 */
export function clientKey(request: Request, where: "local" | "deployed"): string | null {
  if (where === "local") return "loopback";
  const value = request.headers.get(CLIENT_IP_HEADER)?.trim().toLowerCase() ?? "";
  if (IPV4.test(value)) return value;
  if (IPV6.test(value)) return ipv6Block(value);
  return null;
}

/** The /64 block of an IPv6 address, or null when it is not one. */
export function ipv6Block(address: string): string | null {
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] === "" ? [] : (halves[0] ?? "").split(":");
  const tail = halves.length === 2 ? (halves[1] === "" ? [] : (halves[1] ?? "").split(":")) : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [
    ...head,
    ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => "0"),
    ...tail,
  ];
  if (!groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))) return null;
  return `${groups
    .slice(0, 4)
    .map((group) => group.padStart(4, "0"))
    .join(":")}::/64`;
}
