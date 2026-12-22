import * as z from "zod";
import { TraceSchema, type Trace } from "@/lib/schema";

// Where a trace comes from is the caller's choice: a recording, a test fixture or an object in a
// test.
export type TraceSource = (name: string) => Promise<unknown>;

export type LoadResult =
  | { readonly ok: true; readonly trace: Trace }
  | { readonly ok: false; readonly message: string };

export async function loadTrace(name: string, source: TraceSource): Promise<LoadResult> {
  let raw: unknown;
  try {
    raw = await source(name);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    return { ok: false, message: `trace '${name}' could not be loaded: ${reason}` };
  }

  const parsed = TraceSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      message: `trace '${name}' is not a valid trace: ${z.prettifyError(parsed.error)}`,
    };
  }
  return { ok: true, trace: parsed.data };
}

export type PauseResult =
  | { readonly ok: true; readonly pauseAt: number | "last" }
  | { readonly ok: false; readonly message: string };

// `raw` comes from the URL. An invalid value is an error, never a silent fallback.
export function resolvePause(
  raw: string | null,
  trace: Trace,
  fallback: number | "last" = "last",
): PauseResult {
  if (raw === null) return checkIndex(fallback, trace);
  if (raw === "last") return { ok: true, pauseAt: "last" };
  if (!/^\d+$/.test(raw)) {
    return { ok: false, message: `pause '${raw}' is neither a number nor 'last'` };
  }
  return checkIndex(Number.parseInt(raw, 10), trace);
}

function checkIndex(pauseAt: number | "last", trace: Trace): PauseResult {
  if (pauseAt === "last") return { ok: true, pauseAt };
  if (pauseAt >= trace.events.length) {
    return {
      ok: false,
      message: `pause ${pauseAt} is out of range: the trace has ${trace.events.length} events`,
    };
  }
  return { ok: true, pauseAt };
}
