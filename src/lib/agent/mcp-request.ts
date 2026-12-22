import { NO_STORE_HEADERS } from "@/lib/agent/route-headers";

// What `/api/mcp` adds around `mcp-handler`. The route is public and reads no secret, so this
// guards the function's memory and the client's cache:
//
// - The body is capped. `mcp-handler` 2 reads a JSON body whole before the SDK's own 4 MiB limit
//   applies. The largest request a client of these tools sends is well under 1 KiB.
// - Nothing is cached or sniffed as another content type.

export const MCP_BODY_MAX_BYTES = 16 * 1024;

const COMMON = NO_STORE_HEADERS;

function withCommonHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(COMMON)) headers.set(key, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

// The MCP SDK's own shape for an oversized body, with this route's limit.
function tooLarge(): Response {
  const body = {
    jsonrpc: "2.0",
    error: {
      code: -32000,
      message: `The request body is over ${String(MCP_BODY_MAX_BYTES)} bytes.`,
    },
    id: null,
  };
  return new Response(JSON.stringify(body), {
    status: 413,
    headers: { "Content-Type": "application/json; charset=utf-8", ...COMMON },
  });
}

/**
 * Whether the body is over `max` bytes. A declared length over it is refused before a byte is read;
 * otherwise a clone is read no further than just past the cap, and the handler gets the original
 * request. A teed stream finishes cancelling only once both branches have, so the clone's cancel is
 * not awaited and the caller cancels the other branch.
 */
async function overCap(request: Request, max: number): Promise<boolean> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (!Number.isFinite(length) || length > max) return true;
  }
  const body = request.clone().body;
  if (body === null) return false;
  const reader = body.getReader();
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return false;
    total += value.byteLength;
    if (total > max) {
      void reader.cancel().catch(() => {});
      return true;
    }
  }
}

/** Wraps an MCP handler so it only sees a body under the cap and its answers are never cached. */
export function cappedMcp(
  handler: (request: Request) => Promise<Response>,
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (await overCap(request, MCP_BODY_MAX_BYTES)) {
      await request.body?.cancel().catch(() => {});
      return tooLarge();
    }
    return withCommonHeaders(await handler(request));
  };
}
