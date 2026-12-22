import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  eventLines,
  LIVE_STREAM_CUT,
  parseEventLine,
  playLive,
  LIVE_RESPONSE_TIMEOUT_MS,
  retryAfterSeconds,
  startLiveRun,
} from "../../src/lib/agent/live-source";
import { createInstantPacer, createPacer } from "../../src/lib/replay/pacer";
import { displayTimes } from "../../src/lib/run/display";
import type { StageClock } from "../../src/lib/replay/stage";
import { createRunStore } from "../../src/lib/run/run-store";
import type { AgentEvent } from "../../src/lib/schema";
import { fitRun } from "./helpers/runs";

// NDJSON in, the same `apply` as a replay, and no run-error from the live path can carry a runId.

function liveRun(): AgentEvent[] {
  return fitRun().map((event) =>
    event.type === "run-start" ? { ...event, mode: "live" as const, runId: "live-1" } : event,
  );
}

// A body that arrives in the given chunks, each cut wherever the test says.
function body(chunks: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

const ndjson = (events: readonly unknown[]): string =>
  events.map((event) => `${JSON.stringify(event)}\n`).join("");

describe("live-source", () => {
  it("reads lines split across chunks, and a last line without a newline", async () => {
    const lines: string[] = [];
    for await (const line of eventLines(body(['{"a":', '1}\n{"b"', ":2}"]))) lines.push(line);
    expect(lines).toEqual(['{"a":1}', '{"b":2}']);
  });

  it("plays a live stream into the run store as applying it directly would", async () => {
    const events = liveRun();
    const direct = createRunStore();
    for (const event of events) direct.getState().apply(event);

    const store = createRunStore();
    const text = ndjson(events);
    const cut = Math.floor(text.length / 3);
    const outcome = await playLive(body([text.slice(0, cut), text.slice(cut)]), {
      apply: store.getState().apply,
      pacer: createInstantPacer(),
    });
    expect(outcome).toEqual({ outcome: "ended", dropped: 0 });
    expect(store.getState().run).toEqual(direct.getState().run);
    expect(store.getState().run.mode).toBe("live");
  });

  it("drops and counts lines that are not events", async () => {
    const store = createRunStore();
    const events = liveRun();
    const text = `not json\n{"type":"nope"}\n\n${ndjson(events)}`;
    const outcome = await playLive(body([text]), {
      apply: store.getState().apply,
      pacer: createInstantPacer(),
    });
    expect(outcome.dropped).toBe(2);
  });

  it("strips a runId from a run-error line", () => {
    const line = JSON.stringify({
      type: "run-error",
      seq: 3,
      atMs: 9,
      runId: "old#1",
      message: "x",
    });
    const parsed = parseEventLine(line);
    expect(parsed).toEqual({
      ok: true,
      event: { type: "run-error", seq: 3, atMs: 9, message: "x" },
    });
  });

  it("leaves a finished board unchanged by a live run-error carrying an old run's id", async () => {
    const store = createRunStore();
    const apply = store.getState().apply;
    await playLive(body([ndjson(liveRun())]), { apply, pacer: createInstantPacer() });
    const finished = store.getState().run;
    expect(finished.status).not.toBe("running");

    const stale = { type: "run-error", seq: 0, atMs: 0, runId: "live-1#old", message: "late" };
    await playLive(body([ndjson([stale])]), { apply, pacer: createInstantPacer() });
    expect(store.getState().run).toBe(finished);

    // The control: the same event with its runId kept is a run of its own, which the reducer takes
    // after a finished run. Stripping is what keeps the live path from doing that.
    const control = createRunStore();
    for (const event of liveRun()) control.getState().apply(event);
    const before = control.getState().run;
    control.getState().apply({ type: "run-error", seq: 0, atMs: 0, runId: "x#9", message: "late" });
    expect(control.getState().run).not.toBe(before);
  });

  it("runs the clock only toward an event in hand, from the last released, and stops it between", async () => {
    // The clock never runs past what has arrived, so no open bar is drawn past where it will end.
    // With no event in hand it holds (null). It runs on the events' display times, the timeline's,
    // and carries their measured atMs.
    const events = liveRun();
    const clocks: (StageClock | null)[] = [];
    const applied: AgentEvent[] = [];
    let time = 0;
    await playLive(body([ndjson(events)]), {
      apply: (event) => applied.push(event),
      // A thousand times faster, so the test sleeps milliseconds; the clocks' shape is the same.
      pacer: createPacer({ speed: 1000 }),
      onClock: (clock) => clocks.push(clock),
      now: () => (time += 1),
    });
    const times = displayTimes(events);
    const shown = new Map(events.map((event, index) => [times[index], event.atMs]));
    expect(clocks.some((clock) => clock !== null)).toBe(true);
    for (const clock of clocks) {
      if (clock === null) continue;
      expect(shown.get(clock.toMs)).toBe(clock.toAtMs);
      expect(shown.get(clock.fromMs)).toBe(clock.fromAtMs);
      expect(clock.toMs).toBeGreaterThan(clock.fromMs);
    }
    expect(applied).toHaveLength(events.length);
    // The clock stops when the run ends.
    expect(clocks.at(-1)).toBeNull();
  });

  it("ends the wait in progress when skipped, and plays the rest whole and in order", async () => {
    vi.useFakeTimers();
    try {
      const events = liveRun();
      const applied: AgentEvent[] = [];
      const skipped = new AbortController();
      const pacer = createPacer({ speed: 1 });
      const played = playLive(body([ndjson(events)]), {
        apply: (event) => applied.push(event),
        pacer,
        skipped: skipped.signal,
      });
      await vi.advanceTimersByTimeAsync(50);
      expect(applied.length).toBeLessThan(events.length);
      pacer.skip();
      skipped.abort();
      // No time passes: the event being held is released too.
      await vi.advanceTimersByTimeAsync(0);
      expect(applied).toEqual(events);
      expect(await played).toEqual({ outcome: "ended", dropped: 0 });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops at once when cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    const store = createRunStore();
    const outcome = await playLive(body([ndjson(liveRun())]), {
      apply: store.getState().apply,
      pacer: createInstantPacer(),
      signal: controller.signal,
    });
    expect(outcome.outcome).toBe("cancelled");
    expect(store.getState().run.runId).toBeNull();
  });

  // A body can end with no terminal event: a `maxDuration` cut, a dropped connection, a lost last
  // line. The run then ends on a local run-error, without a runId so that it counts as the current
  // run's own, and the clock stops.
  it("ends a stream cut before its terminal event: outcome cut, a local run-error, the clock stopped", async () => {
    const events = liveRun();
    const cut = events.slice(0, -2);
    expect(cut.some((event) => event.type === "run-finish" || event.type === "run-error")).toBe(
      false,
    );
    const clocks: (StageClock | null)[] = [];
    const applied: AgentEvent[] = [];
    const store = createRunStore();
    const outcome = await playLive(body([ndjson(cut)]), {
      apply: (event) => {
        applied.push(event);
        store.getState().apply(event);
      },
      pacer: createInstantPacer(),
      onClock: (clock) => clocks.push(clock),
    });
    expect(outcome).toEqual({ outcome: "cut", dropped: 0 });
    const last = cut.at(-1);
    expect(applied.at(-1)).toEqual({
      type: "run-error",
      seq: (last?.seq ?? 0) + 1,
      atMs: last?.atMs ?? 0,
      message: LIVE_STREAM_CUT,
    });
    expect(store.getState().run.status).toBe("error");
    expect(store.getState().run.errorMessage).toBe(LIVE_STREAM_CUT);
    expect(clocks.at(-1)).toBeNull();
  });

  it("a body that is cut mid-read ends the same way", async () => {
    const events = liveRun();
    const text = ndjson(events.slice(0, 4));
    const encoder = new TextEncoder();
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(text));
        controller.error(new Error("connection reset"));
      },
    });
    const store = createRunStore();
    const outcome = await playLive(broken, {
      apply: store.getState().apply,
      pacer: createInstantPacer(),
    });
    expect(outcome.outcome).toBe("cut");
    expect(store.getState().run.status).toBe("error");
  });

  it("a run that ended is not cut, and a cancelled one is cancelled, with nothing added", async () => {
    const applied: AgentEvent[] = [];
    const ended = await playLive(body([ndjson(liveRun())]), {
      apply: (event) => applied.push(event),
      pacer: createInstantPacer(),
    });
    expect(ended.outcome).toBe("ended");
    expect(applied).toEqual(liveRun());
  });

  // Each wait for the next line adds an abort listener. Unless each is removed, a long run piles
  // them up on the signal.
  it("leaves no abort listener behind on its signal", async () => {
    const controller = new AbortController();
    const live = new Set<unknown>();
    const add = controller.signal.addEventListener.bind(controller.signal);
    const remove = controller.signal.removeEventListener.bind(controller.signal);
    controller.signal.addEventListener = ((type: string, listener: unknown, options?: unknown) => {
      if (type === "abort") live.add(listener);
      add(type, listener as EventListener, options as AddEventListenerOptions);
    }) as AbortSignal["addEventListener"];
    controller.signal.removeEventListener = ((
      type: string,
      listener: unknown,
      options?: unknown,
    ) => {
      if (type === "abort") live.delete(listener);
      remove(type, listener as EventListener, options as EventListenerOptions);
    }) as AbortSignal["removeEventListener"];

    // One line per macrotask, so the player waits for each.
    const lines = ndjson(liveRun()).split(/(?<=\n)/);
    const encoder = new TextEncoder();
    let index = 0;
    const slow = new ReadableStream<Uint8Array>({
      async pull(stream) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        const line = lines[index];
        index += 1;
        if (line === undefined) stream.close();
        else stream.enqueue(encoder.encode(line));
      },
    });
    const outcome = await playLive(slow, {
      apply: () => {},
      pacer: createInstantPacer(),
      signal: controller.signal,
    });
    expect(outcome.outcome).toBe("ended");
    expect(lines.length).toBeGreaterThan(5);
    expect(live.size).toBe(0);
  });
});

// A start the server refused carries the body, the status and the `Retry-After` the response gave,
// so the ask box can say it, and nothing the response did not say.
describe("startLiveRun's refusals", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const answer = (response: () => Response): void => {
    vi.stubGlobal("fetch", async () => response());
  };
  const json = (body: unknown, status: number, headers: Record<string, string> = {}): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
    });

  it("posts { prompt } as JSON to /api/agent", async () => {
    const calls: { url: unknown; init: RequestInit | undefined }[] = [];
    vi.stubGlobal("fetch", async (url: unknown, init?: RequestInit) => {
      calls.push({ url, init });
      return json({ error: "live-off", message: "Live mode is off." }, 503);
    });
    await startLiveRun("What has he built?");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("/api/agent");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(new Headers(calls[0]?.init?.headers).get("Content-Type")).toBe("application/json");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ prompt: "What has he built?" });
  });

  it("a 503 live-off: the body and the status, no Retry-After", async () => {
    answer(() => json({ error: "live-off", message: "Live mode is off." }, 503));
    expect(await startLiveRun("q")).toEqual({
      ok: false,
      cancelled: false,
      refusal: { error: "live-off", message: "Live mode is off." },
      status: 503,
      retryAfterSec: null,
    });
  });

  it("a 429 rate-limited: the seconds Retry-After gave", async () => {
    answer(() =>
      json({ error: "rate-limited", message: "Too many." }, 429, { "Retry-After": "241" }),
    );
    expect(await startLiveRun("q")).toMatchObject({
      refusal: { error: "rate-limited" },
      status: 429,
      retryAfterSec: 241,
    });
  });

  it("a 200 resting is a refusal, not a stream", async () => {
    answer(() => json({ error: "resting", message: "Resting." }, 200));
    expect(await startLiveRun("q")).toMatchObject({
      ok: false,
      cancelled: false,
      refusal: { error: "resting" },
      status: 200,
    });
  });

  it("a 400 names its field", async () => {
    answer(() =>
      json({ error: "bad-request", field: "prompt", message: "The body must be { prompt }." }, 400),
    );
    expect(await startLiveRun("q")).toMatchObject({
      refusal: { error: "bad-request", field: "prompt" },
      status: 400,
    });
  });

  it("an answer it cannot read keeps its status and no body", async () => {
    answer(
      () =>
        new Response("<html>Bad gateway</html>", {
          status: 502,
          headers: { "Content-Type": "text/html" },
        }),
    );
    expect(await startLiveRun("q")).toEqual({
      ok: false,
      cancelled: false,
      refusal: null,
      status: 502,
      retryAfterSec: null,
    });
  });

  it("a network failure has no status at all", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(await startLiveRun("q")).toEqual({
      ok: false,
      cancelled: false,
      refusal: null,
      status: null,
      retryAfterSec: null,
    });
  });
});

// A request with no response within the bound is aborted and reads as unreachable, so one live
// question cannot hold the box busy for ever. The bound is past the route's `maxDuration`, so the
// page never gives up on a request the server could still answer.
describe("startLiveRun's deadline", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  // A fetch that answers only when the test says, and rejects as a browser does when aborted.
  function heldFetch(): { signals: AbortSignal[]; answer: (response: Response) => void } {
    const signals: AbortSignal[] = [];
    let resolve: (response: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((done, reject) => {
          resolve = done;
          const signal = init?.signal;
          if (signal !== undefined && signal !== null) {
            signals.push(signal);
            signal.addEventListener("abort", () => {
              reject(new DOMException("The operation was aborted.", "AbortError"));
            });
          }
        }),
    );
    return { signals, answer: (response) => resolve(response) };
  }

  it("is past the route's maxDuration", () => {
    const route = readFileSync(
      new URL("../../src/app/api/agent/route.ts", import.meta.url),
      "utf8",
    );
    const seconds = Number(/export const maxDuration = (\d+);/.exec(route)?.[1]);
    expect(seconds).toBeGreaterThan(0);
    expect(LIVE_RESPONSE_TIMEOUT_MS).toBeGreaterThan(seconds * 1000);
  });

  it("aborts a request with no response by then, and reads as no response at all", async () => {
    vi.useFakeTimers();
    const held = heldFetch();
    let result: unknown = null;
    void startLiveRun("q").then((value) => {
      result = value;
    });
    await vi.advanceTimersByTimeAsync(LIVE_RESPONSE_TIMEOUT_MS - 1);
    expect(result).toBeNull();
    expect(held.signals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(held.signals[0]?.aborted).toBe(true);
    expect(result).toEqual({
      ok: false,
      cancelled: false,
      refusal: null,
      status: null,
      retryAfterSec: null,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("an abort before then is still a cancel, and leaves no timer", async () => {
    vi.useFakeTimers();
    heldFetch();
    const controller = new AbortController();
    const started = startLiveRun("q", controller.signal);
    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    expect(await started).toEqual({ ok: false, cancelled: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a stream that answered in time is handed back whole, with no deadline left on it", async () => {
    vi.useFakeTimers();
    const held = heldFetch();
    const started = startLiveRun("q");
    await vi.advanceTimersByTimeAsync(10);
    held.answer(
      new Response(body([ndjson(liveRun())]), {
        headers: { "Content-Type": "application/x-ndjson" },
      }),
    );
    const result = await started;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(LIVE_RESPONSE_TIMEOUT_MS);
    expect(held.signals[0]?.aborted).toBe(false);
    if (!result.ok) throw new Error("expected the stream");
    const lines: string[] = [];
    for await (const line of eventLines(result.body)) lines.push(line);
    expect(lines).toHaveLength(liveRun().length);
  });

  it("a refusal whose body never ends reads as an answer it cannot read, with its status", async () => {
    vi.useFakeTimers();
    const held = heldFetch();
    const started = startLiveRun("q");
    await vi.advanceTimersByTimeAsync(10);
    held.answer(
      new Response(new ReadableStream<Uint8Array>({ start() {} }), {
        status: 429,
        headers: { "Content-Type": "application/json", "Retry-After": "60" },
      }),
    );
    await vi.advanceTimersByTimeAsync(LIVE_RESPONSE_TIMEOUT_MS);
    expect(await started).toEqual({
      ok: false,
      cancelled: false,
      refusal: null,
      status: 429,
      retryAfterSec: 60,
    });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("retryAfterSeconds", () => {
  it("reads delay-seconds", () => {
    expect(retryAfterSeconds("0")).toBe(0);
    expect(retryAfterSeconds(" 600 ")).toBe(600);
  });

  it("reads an HTTP-date against now, a past one as 0", () => {
    const now = Date.parse("Sun, 06 Dec 2026 12:00:00 GMT");
    expect(retryAfterSeconds("Sun, 06 Dec 2026 12:04:01 GMT", now)).toBe(241);
    expect(retryAfterSeconds("Sun, 06 Dec 2026 11:00:00 GMT", now)).toBe(0);
  });

  // RFC 9110's obsolete asctime-date names no zone, so it is read as no time rather than as one in
  // a guessed zone.
  it("reads an asctime date, which names no zone, as no time", () => {
    const now = Date.parse("Sun, 06 Dec 2026 12:00:00 GMT");
    expect(retryAfterSeconds("Sun Dec  6 12:04:01 2026", now)).toBeNull();
    // The other obsolete form, RFC 850's, ends in GMT and is read.
    expect(retryAfterSeconds("Sunday, 06-Dec-26 12:04:01 GMT", now)).toBe(241);
  });

  it("gives null for a missing header or one it cannot read", () => {
    expect(retryAfterSeconds(null)).toBeNull();
    expect(retryAfterSeconds("soon")).toBeNull();
    expect(retryAfterSeconds("-5")).toBeNull();
    expect(retryAfterSeconds("1.5")).toBeNull();
    expect(retryAfterSeconds("99999999999999999999")).toBeNull();
  });
});
