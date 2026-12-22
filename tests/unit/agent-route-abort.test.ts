import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AgentEventSchema, type AgentEvent } from "../../src/lib/schema";
import { scriptedModel, textStep, usage } from "./helpers/mock-model";

// A live run is stopped from either side: by the request's abort signal, or by cancelling the
// response stream, for a platform that never fires the signal. The SDK and the adapter are real;
// the model and the limits are mocked.

type ProviderPart = ReturnType<typeof textStep>[number];

const state = vi.hoisted(() => ({
  env: {
    LIVE_AGENT: "on" as "on" | "off",
    ANTHROPIC_API_KEY: "test-key" as string | undefined,
    VERCEL_ENV: undefined as string | undefined,
    VERCEL: undefined as string | undefined,
    NODE_ENV: "development" as string | undefined,
  },
  model: null as unknown,
  // What the route handed the settle: the promise of what the run spent.
  spent: [] as Promise<number>[],
  logs: [] as string[],
}));

vi.mock("../../src/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/env")>()),
  env: state.env,
}));
vi.mock("../../src/lib/agent/limits", () => ({
  checkLimits: () =>
    Promise.resolve({
      ok: true,
      reservation: { key: null, tokens: 0 },
    }),
  settleAfterResponse: (_reservation: unknown, spent: Promise<number>) => {
    state.spent.push(spent);
  },
}));
vi.mock("@ai-sdk/anthropic", () => ({
  createAnthropic: () => () => state.model,
}));

const { POST } = await import("../../src/app/api/agent/route");

const STEP_MAX = 1200;
const PROMPT = "What has he built for the energy company?";

// A model whose one step writes its first words and then waits. `heeds` decides whether it listens
// to its abort signal (ending its stream with an AbortError, as a cancelled fetch would) or stays
// silent whatever happens, as a provider that never answers again would. `seen` records the signal.
function heldModel(heeds: boolean): { model: MockLanguageModelV4; seen: AbortSignal[] } {
  const seen: AbortSignal[] = [];
  const model = new MockLanguageModelV4({
    doStream: ({ abortSignal }) => {
      if (abortSignal !== undefined) seen.push(abortSignal);
      const stream = new ReadableStream<ProviderPart>({
        start(controller) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          controller.enqueue({ type: "text-start", id: "t1" });
          controller.enqueue({ type: "text-delta", id: "t1", delta: "He built" });
          if (!heeds) return;
          const fail = (): void =>
            controller.error(new DOMException("The operation was aborted.", "AbortError"));
          if (abortSignal?.aborted === true) fail();
          else abortSignal?.addEventListener("abort", fail, { once: true });
        },
      });
      return Promise.resolve({ stream });
    },
  });
  return { model, seen };
}

function request(signal?: AbortSignal): Request {
  return new Request("http://localhost:3000/api/agent", {
    method: "POST",
    headers: { "Content-Type": "application/json", Host: "localhost:3000" },
    body: JSON.stringify({ prompt: PROMPT }),
    ...(signal === undefined ? {} : { signal }),
  });
}

/** Reads the response until the model's first words have arrived, and returns the reader. */
async function readUntilText(response: Response): Promise<ReadableStreamDefaultReader<Uint8Array>> {
  const reader = response.body?.getReader();
  if (reader === undefined) throw new Error("no body");
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes('"text-delta"')) {
    const { done, value } = await reader.read();
    if (done) throw new Error("the stream ended before the model wrote");
    text += decoder.decode(value, { stream: true });
  }
  return reader;
}

function events(text: string): AgentEvent[] {
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => AgentEventSchema.parse(JSON.parse(line)));
}

function runLines(): string[] {
  return state.logs.filter((line) => /^\[api\/agent\] run [0-9a-f-]{36} /.test(line));
}

/** Resolves with what the run spent, or rejects when the run has not ended within `ms`. */
function settled(ms = 2000): Promise<number> {
  const spent = state.spent[0];
  if (spent === undefined) return Promise.reject(new Error("the settle was not scheduled"));
  return Promise.race([
    spent,
    new Promise<number>((_, reject) =>
      setTimeout(() => reject(new Error("the run did not end")), ms),
    ),
  ]);
}

beforeEach(() => {
  state.spent.length = 0;
  state.logs.length = 0;
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    state.logs.push(args.map(String).join(" "));
  });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    state.logs.push(args.map(String).join(" "));
  });
});

describe("POST /api/agent · a run is stopped from either side", () => {
  it("aborts the model when the reader cancels and the request's signal never fires", async () => {
    const { model, seen } = heldModel(true);
    state.model = model;
    const visitor = new AbortController();
    const response = await POST(request(visitor.signal));
    const reader = await readUntilText(response);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.aborted).toBe(false);

    // Only the stream is cancelled; the request's own signal never fires.
    await reader.cancel();
    expect(seen[0]?.aborted).toBe(true);
    expect(visitor.signal.aborted).toBe(false);

    // The run ends through its own code: one step's maximum is charged, and one line logged.
    expect(await settled()).toBe(STEP_MAX);
    expect(runLines()).toEqual([
      expect.stringMatching(
        /^\[api\/agent\] run [0-9a-f-]{36} aborted by the reader \(request signal not fired\) at step 1, charged 1200 output tokens$/,
      ),
    ]);
  });

  it("aborts the model when the request's signal fires, and the stream ends without a terminal event", async () => {
    const { model, seen } = heldModel(true);
    state.model = model;
    const visitor = new AbortController();
    const response = await POST(request(visitor.signal));
    const reader = await readUntilText(response);

    visitor.abort();
    expect(seen[0]?.aborted).toBe(true);

    // The rest of the body still reads to its end: an abort emits nothing.
    const decoder = new TextDecoder();
    let rest = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      rest += decoder.decode(value, { stream: true });
    }
    expect(events(rest).map((event) => event.type)).not.toContain("run-finish");
    expect(events(rest).map((event) => event.type)).not.toContain("run-error");
    expect(await settled()).toBe(STEP_MAX);
    expect(runLines()).toEqual([
      expect.stringMatching(
        /run [0-9a-f-]{36} aborted by the request \(request signal fired\) at step 1, charged 1200 output tokens$/,
      ),
    ]);
  });

  it("ends the run when the reader cancels, even if the provider never answers again", async () => {
    // The provider ignores the abort and never closes its stream. The SDK stops reading it once
    // the signal fires, so the run, its settle and its log line do not wait for `maxDuration`.
    const { model, seen } = heldModel(false);
    state.model = model;
    const response = await POST(request());
    const reader = await readUntilText(response);
    await reader.cancel();
    expect(seen[0]?.aborted).toBe(true);
    expect(await settled()).toBe(STEP_MAX);
    expect(runLines()).toHaveLength(1);
    expect(runLines()[0]).toMatch(/aborted by the reader/);
  });

  it("logs a finished run once, with what it was charged, and never aborts the model", async () => {
    const { seen, model } = (() => {
      const signals: AbortSignal[] = [];
      const scripted = scriptedModel([textStep(["He built things."], usage(300, 60))]);
      const inner = scripted.doStream.bind(scripted);
      scripted.doStream = (options) => {
        if (options.abortSignal !== undefined) signals.push(options.abortSignal);
        return inner(options);
      };
      return { seen: signals, model: scripted };
    })();
    state.model = model;
    const response = await POST(request());
    expect(events(await response.text()).at(-1)?.type).toBe("run-finish");
    expect(await settled()).toBe(60);
    expect(seen[0]?.aborted).toBe(false);
    expect(runLines()).toEqual([
      expect.stringMatching(/run [0-9a-f-]{36} finished at step 1, charged 60 output tokens$/),
    ]);
  });

  it("logs nothing the visitor or the model wrote", async () => {
    const { model } = heldModel(true);
    state.model = model;
    const reader = await readUntilText(await POST(request()));
    await reader.cancel();
    await settled();
    const all = state.logs.join("\n");
    expect(all).not.toContain("energy company");
    expect(all).not.toContain("He built");
  });

  it("logs no run line for a run the gate refused: the gate's own line names it", async () => {
    state.model = heldModel(true).model;
    const response = await POST(
      new Request("http://localhost:3000/api/agent", {
        method: "POST",
        headers: { "Content-Type": "application/json", Host: "localhost:3000" },
        body: JSON.stringify({ prompt: "   " }),
      }),
    );
    expect(events(await response.text()).at(-1)?.type).toBe("run-finish");
    expect(await settled()).toBe(0);
    expect(runLines()).toEqual([expect.stringMatching(/refused by the gate/)]);
  });
});
