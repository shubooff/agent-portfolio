// On every answer of the POST-only routes: never cached, and never sniffed as another content type.
export const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
} as const;

/**
 * The answer of a POST-only route to every other method. A route must export it for each of them,
 * because Next.js answers a method that is not exported itself, without these headers. It names no
 * `Access-Control-*` header, so a cross-origin preflight still fails.
 */
export function methodNotAllowed(): Response {
  return new Response(null, { status: 405, headers: { Allow: "POST", ...NO_STORE_HEADERS } });
}
