import {
  type AgentEvent,
  AgentEventSchema,
  AgentRefusalSchema,
  type AgentRefusal,
} from "@/lib/schema";
import type { Pacer } from "@/lib/replay/pacer";
import { type StageClock, towardClock } from "@/lib/replay/stage";

// The client half of a live run. It reads `/api/agent`'s NDJSON, parses each line and releases the
// events in order through the same pacer as a recorded run. It imports nothing from `ai`, so the
// SDK stays on the server.
//
// The clock only ever runs toward an event already received and holds at the last released one
// otherwise, so nothing is drawn past a time that has not arrived. An event that arrives after the
// clock stopped is held while the clock travels to it.
//
// A run-error read from the stream always belongs to the current run, so any `runId` on it is
// removed.

export type LiveLine = { readonly ok: true; readonly event: AgentEvent } | { readonly ok: false };

export function parseEventLine(line: string): LiveLine {
  if (line.trim().length === 0) return { ok: false };
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return { ok: false };
  }
  const parsed = AgentEventSchema.safeParse(raw);
  if (!parsed.success) return { ok: false };
  const event = parsed.data;
  if (event.type === "run-error" && event.runId !== undefined) {
    return {
      ok: true,
      event: { type: "run-error", seq: event.seq, atMs: event.atMs, message: event.message },
    };
  }
  return { ok: true, event };
}

// The body's lines, with a partial last line held until its newline or the end of the body. An
// abort cancels the read directly, because the body may not be tied to that signal.
export async function* eventLines(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const stop = (): void => {
    reader.cancel().catch(() => {});
  };
  if (signal?.aborted === true) stop();
  signal?.addEventListener("abort", stop, { once: true });
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        yield buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.length > 0) yield buffer;
  } finally {
    signal?.removeEventListener("abort", stop);
    reader.releaseLock();
  }
}

export type LiveDeps = {
  readonly apply: (event: AgentEvent) => void;
  readonly pacer: Pacer;
  // Told of each clock, and null while none runs. Absent in tests that do not draw.
  readonly onClock?: (clock: StageClock | null) => void;
  readonly now?: () => number;
  readonly signal?: AbortSignal;
  // Aborted when the visitor skips the run: the wait in progress ends, the run goes on.
  readonly skipped?: AbortSignal;
  // False under reduced motion, where nothing moves between events: a late event is then not held
  // for the clock to reach it. Defaults to true.
  readonly animate?: boolean;
};

export type LiveOutcome = {
  // `cut`: the body ended or broke before a terminal event (a function time limit, a dropped
  // connection). The run is then ended locally.
  readonly outcome: "ended" | "cancelled" | "cut";
  // Lines that were not an event.
  readonly dropped: number;
};

type Arrival = { readonly event: AgentEvent; readonly at: number };

/** The message of the run-error a cut stream ends on. */
export const LIVE_STREAM_CUT = "The live run's connection ended before the run finished.";

function sleep(ms: number, signals: readonly (AbortSignal | undefined)[]): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0 || signals.some((signal) => signal?.aborted === true)) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      for (const signal of signals) signal?.removeEventListener("abort", done);
      resolve();
    }
    for (const signal of signals) signal?.addEventListener("abort", done, { once: true });
  });
}

// Plays one live response. Reading and releasing run side by side, so an event's arrival time is
// known while an earlier one is still held.
export async function playLive(
  body: ReadableStream<Uint8Array>,
  deps: LiveDeps,
): Promise<LiveOutcome> {
  const now = deps.now ?? (() => performance.now());
  const queue: Arrival[] = [];
  let dropped = 0;
  let reading = true;
  let wake: (() => void) | null = null;
  const notify = (): void => {
    const resume = wake;
    wake = null;
    resume?.();
  };
  const cancelled = (): boolean => deps.signal?.aborted === true;

  const reader = (async () => {
    try {
      for await (const line of eventLines(body, deps.signal)) {
        if (cancelled()) break;
        const parsed = parseEventLine(line);
        if (!parsed.ok) {
          if (line.trim().length > 0) dropped += 1;
          continue;
        }
        queue.push({ event: parsed.event, at: now() });
        notify();
      }
    } catch {
      // The body broke mid-read (a cancelled fetch). What arrived is still played.
    } finally {
      reading = false;
      notify();
    }
  })();

  deps.pacer.reset();
  const animate = deps.animate ?? true;
  let lastReleaseAt: number | null = null;
  let lastAtMs = 0;
  let lastMs = 0;
  let lastSeq = -1;
  let ended = false;

  for (;;) {
    if (cancelled()) break;
    const next = queue.shift();
    if (next === undefined) {
      if (!reading) break;
      deps.signal?.addEventListener("abort", notify, { once: true });
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
      deps.signal?.removeEventListener("abort", notify);
      continue;
    }
    const wait = deps.pacer.next(next.event);
    const ms = deps.pacer.shown();
    if (lastReleaseAt !== null) {
      // An event already in hand when its predecessor was released is due after its wait. One that
      // arrived later finds the clock stopped, and is held from its arrival while the clock travels
      // the gap (at most the wait), so the clock never jumps.
      const from = Math.max(lastReleaseAt, next.at);
      const travel = animate ? Math.min(Math.max(0, ms - lastMs), wait) : 0;
      const due = Math.max(lastReleaseAt + wait, next.at + (next.at > lastReleaseAt ? travel : 0));
      deps.onClock?.(
        towardClock(
          {
            fromMs: lastMs,
            toMs: ms,
            fromAtMs: lastAtMs,
            toAtMs: next.event.atMs,
            waitMs: due - from,
          },
          from,
        ),
      );
      await sleep(due - now(), [deps.signal, deps.skipped]);
      if (cancelled()) break;
    }
    deps.apply(next.event);
    lastReleaseAt = now();
    lastAtMs = next.event.atMs;
    lastMs = ms;
    lastSeq = next.event.seq;
    const terminal = next.event.type === "run-finish" || next.event.type === "run-error";
    if (terminal) ended = true;
    // The clock stops here until the next event is in hand.
    deps.onClock?.(null);
  }

  await reader;
  if (cancelled()) return { outcome: "cancelled", dropped };
  if (ended) return { outcome: "ended", dropped };
  // The body ended with the run still open. End it with a run-error at the last released event's
  // time, so nothing is shown past what arrived.
  deps.onClock?.(null);
  deps.apply(
    AgentEventSchema.parse({
      type: "run-error",
      seq: lastSeq + 1,
      atMs: lastAtMs,
      message: LIVE_STREAM_CUT,
    }),
  );
  return { outcome: "cut", dropped };
}

// What a refused start said, and nothing more. `refusal` is null when the body could not be read,
// `status` when no response arrived, and `retryAfterSec` when `Retry-After` gave no readable time.
export type LiveRefusal = {
  readonly refusal: AgentRefusal | null;
  readonly status: number | null;
  readonly retryAfterSec: number | null;
};

export type LiveStart =
  | { readonly ok: true; readonly body: ReadableStream<Uint8Array> }
  | ({ readonly ok: false; readonly cancelled: false } & LiveRefusal)
  | { readonly ok: false; readonly cancelled: true };

const CANCELLED: LiveStart = { ok: false, cancelled: true };

// `Retry-After` in whole seconds: a number of seconds, or an HTTP date. A date in the past is 0,
// and anything unreadable is null, so the interface names no time rather than an invented one.
export function retryAfterSeconds(header: string | null, now: number = Date.now()): number | null {
  if (header === null) return null;
  const value = header.trim();
  if (/^\d+$/.test(value)) {
    const seconds = Number(value);
    return Number.isSafeInteger(seconds) ? seconds : null;
  }
  // Only dates ending in GMT are read. The obsolete asctime form names no zone, and `Date.parse`
  // would read it in the browser's own zone. This also keeps "1.5" and "-5" from parsing as dates.
  if (!value.endsWith("GMT")) return null;
  const at = Date.parse(value);
  if (Number.isNaN(at)) return null;
  return Math.max(0, Math.ceil((at - now) / 1000));
}

// How long to wait for a response before giving a live request up. It must stay longer than the
// route's `maxDuration` of 60 s: giving up sooner could abandon a request the server still accepts,
// which would reserve budget and use the visitor's allowance. The extra 10 s cover what that limit
// does not, such as BotID's challenge script, transit and a cold start.
export const LIVE_RESPONSE_TIMEOUT_MS = 70_000;

// Rejects when `signal` aborts, so a read that ignores the signal can be raced.
function onAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

// Posts the prompt and hands back the stream, or what the refusal said. An abort before the stream
// is handed back is `cancelled`, not a refusal. A request with no response within `timeoutMs` is a
// refusal with no status, as a network failure is. The deadline ends once the stream is handed
// back, because the server bounds the run's own length.
export async function startLiveRun(
  prompt: string,
  signal?: AbortSignal,
  timeoutMs: number = LIVE_RESPONSE_TIMEOUT_MS,
): Promise<LiveStart> {
  const request = new AbortController();
  const forward = (): void => {
    request.abort(signal?.reason);
  };
  if (signal?.aborted === true) forward();
  signal?.addEventListener("abort", forward, { once: true });
  const timer = setTimeout(() => {
    request.abort(new DOMException("The live request had no response in time.", "TimeoutError"));
  }, timeoutMs);
  try {
    let response: Response;
    try {
      response = await fetch("/api/agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt }),
        signal: request.signal,
      });
    } catch {
      return signal?.aborted === true
        ? CANCELLED
        : { ok: false, cancelled: false, refusal: null, status: null, retryAfterSec: null };
    }
    const type = response.headers.get("Content-Type") ?? "";
    if (response.ok && type.startsWith("application/x-ndjson") && response.body !== null) {
      if (signal?.aborted === true) {
        await response.body.cancel().catch(() => {});
        return CANCELLED;
      }
      return { ok: true, body: response.body };
    }
    let raw: unknown = null;
    try {
      raw = await Promise.race([response.json(), onAbort(request.signal)]);
    } catch {
      raw = null;
      await response.body?.cancel().catch(() => {});
    }
    if (signal?.aborted === true) return CANCELLED;
    const refusal = AgentRefusalSchema.safeParse(raw);
    return {
      ok: false,
      cancelled: false,
      refusal: refusal.success ? refusal.data : null,
      status: response.status,
      retryAfterSec: retryAfterSeconds(response.headers.get("Retry-After")),
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", forward);
  }
}

// What asking one live question came to. `busy` means another live question was still in flight, so
// no request was made.
export type LivePlay =
  | {
      readonly kind: "played";
      readonly outcome: Exclude<LiveOutcome["outcome"], "cancelled">;
      readonly dropped: number;
    }
  | { readonly kind: "cancelled" }
  | { readonly kind: "busy" }
  | ({ readonly kind: "refused" } & LiveRefusal);
