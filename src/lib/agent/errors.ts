// Reads the HTTP status and request id off a thrown provider error without trusting its shape. The
// AI SDK throws an `APICallError`, or a `RetryError` once its retries give up; the latter carries
// no status itself, only the last `APICallError` as `lastError`.

const REQUEST_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && key in value
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** The error's HTTP status, or that of the last error a retry gave up on. */
export function statusOf(cause: unknown): number | undefined {
  for (let current = cause, depth = 0; depth < 4 && current !== undefined; depth += 1) {
    const status = field(current, "statusCode");
    if (typeof status === "number" && Number.isInteger(status)) return status;
    current = field(current, "lastError");
  }
  return undefined;
}

/** The provider's request id from the response headers, when it looks like one. */
export function requestIdOf(cause: unknown): string | undefined {
  for (let current = cause, depth = 0; depth < 4 && current !== undefined; depth += 1) {
    const headers = field(current, "responseHeaders");
    for (const key of ["request-id", "x-request-id"]) {
      const id = field(headers, key);
      if (typeof id === "string" && REQUEST_ID.test(id)) return id;
    }
    current = field(current, "lastError");
  }
  return undefined;
}
