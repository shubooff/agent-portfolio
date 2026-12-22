import { existsSync, readFileSync } from "node:fs";
import { expect, type Page, test } from "./helpers/boot-seen";
import { parseEventLine } from "@/lib/agent/live-source";
import { type AgentEvent, type Trace, TraceSchema } from "@/lib/schema";

// A live run plays like a replay of the same events: the board plays to its end before the answer
// opens. Two streams are used, a real response with its captured timing and a recording slowed
// down. The `get_about` tool card replays that recording, for comparison.

type Arrival = { readonly at: number; readonly line: string };

const stream = JSON.parse(
  readFileSync(new URL("../fixtures/live/fit-stream.json", import.meta.url), "utf8"),
) as { readonly prompt: string; readonly arrivals: readonly Arrival[] };

const RECORDING = new URL("../sample-site/traces/story.json", import.meta.url);

function story(): Trace {
  if (!existsSync(RECORDING)) {
    throw new Error("traces/story.json is not recorded yet: run `pnpm trace:record story`");
  }
  return TraceSchema.parse(JSON.parse(readFileSync(RECORDING, "utf8")));
}

// A slower model's stream: each event is held until the next step boundary arrives, so events come
// in bursts, and every time is scaled by `slow`.
function bursts(events: readonly AgentEvent[], prompt: string, slow: number): Arrival[] {
  const boundary = new Set(["context-ready", "step-start", "step-finish", "run-finish"]);
  const scaled = events.map((event): AgentEvent => {
    const atMs = Math.round(event.atMs * slow);
    if (event.type === "run-start") {
      return { ...event, atMs, runId: "live-run", mode: "live", queryId: null, prompt };
    }
    if (event.type === "run-finish") return { ...event, atMs, totalMs: atMs };
    return { ...event, atMs };
  });
  const out: Arrival[] = [];
  let held: AgentEvent[] = [];
  for (const event of scaled) {
    held.push(event);
    if (!boundary.has(event.type)) continue;
    for (const one of held) out.push({ at: event.atMs, line: JSON.stringify(one) });
    held = [];
  }
  return out;
}

const STUB_CHALLENGE = { b: 1, v: "e2e", e: "", d: 0 };

// The live endpoint, at the page's `fetch`: each line enqueued `at` ms after the request.
// Playwright's `route.fulfill` would hand the page the whole body at once.
async function serveLive(page: Page, arrivals: readonly Arrival[]): Promise<void> {
  await page.route(/\/a-4-a\/c\.js(\?|$)/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/javascript",
      body: `window.V_C.push(${JSON.stringify(STUB_CHALLENGE)});`,
    }),
  );
  await page.addInitScript((lines: readonly Arrival[]) => {
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.endsWith("/api/agent")) return original(input, init);
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          let sent = 0;
          for (const { at, line } of lines) {
            setTimeout(() => {
              controller.enqueue(encoder.encode(`${line}\n`));
              sent += 1;
              if (sent === lines.length) controller.close();
            }, at);
          }
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "Content-Type": "application/x-ndjson; charset=utf-8" },
      });
    };
  }, arrivals);
}

type Sample = {
  readonly t: number;
  readonly run: string | null;
  readonly drawer: string | null;
  readonly height: string;
  readonly agent: string;
  readonly tools: string;
  readonly gate: string | null;
  readonly cards: number;
  readonly rows: string;
  readonly meta: string;
  // The answer line: what is shown, and whether it is the whole line.
  readonly shown: number | null;
  readonly whole: boolean;
};

async function startSampling(page: Page): Promise<void> {
  await page.evaluate(() => {
    const samples: unknown[] = [];
    const started = performance.now();
    // Each frame is read in a task queued from its animation frame callback, so after that frame's
    // layout, its resize observers (the drawer's height) and its paint: what the visitor saw. Read
    // in the callback itself, a frame shows the layout from before the island's measure.
    // An event applied between the frame and that task is not painted yet, and its layout is not
    // measured, so such a reading is dropped.
    const runNow = (): string | null =>
      document.querySelector('main[data-region="board"]')?.getAttribute("data-run") ?? null;
    const read = (painted: string | null): void => {
      if (runNow() !== painted) return;
      const drawer = document.querySelector<HTMLElement>('[data-region="drawer"]');
      const line = document.querySelector('[data-region="drawer"] #panel-answer .ans-line');
      const typed = line?.querySelector('[data-part="typed"]') ?? null;
      samples.push({
        t: Math.round(performance.now() - started),
        run: document.querySelector('main[data-region="board"]')?.getAttribute("data-run") ?? null,
        drawer: drawer?.getAttribute("data-drawer") ?? null,
        height: drawer?.style.getPropertyValue("--drawer-h") ?? "",
        agent: [...document.querySelectorAll('[data-region="agent"] [data-s]')]
          .map((el) => el.getAttribute("data-s"))
          .join(","),
        tools: [...document.querySelectorAll('[data-region="tools"] [data-s]')]
          .map((el) => el.getAttribute("data-s"))
          .join(","),
        gate: document.querySelector('[data-region="gate"]')?.getAttribute("data-s") ?? null,
        cards: document.querySelectorAll('[data-region="drawer"] #panel-answer article.card')
          .length,
        rows: [...document.querySelectorAll('[data-region="timeline"] .run__l')]
          .map((el) => el.textContent ?? "")
          .join("|"),
        meta: document.querySelector('[data-part="run-meta"]')?.textContent ?? "",
        shown: line === null ? null : (typed?.textContent ?? line.textContent ?? "").length,
        whole: line !== null && typed === null,
      });
    };
    const frame = (): void => {
      setTimeout(read, 0, runNow());
      requestAnimationFrame(frame);
    };
    Object.assign(window, { __samples: samples });
    requestAnimationFrame(frame);
  });
}

async function samplesOf(page: Page): Promise<readonly Sample[]> {
  return page.evaluate(() => (window as unknown as { __samples: Sample[] }).__samples);
}

async function open(page: Page): Promise<void> {
  await page.goto("/?live=on");
  await page.waitForFunction(() => {
    const input = document.querySelector('[data-region="ask"] input');
    return input !== null && Object.keys(input).some((key) => key.startsWith("__reactProps"));
  });
  // The welcome opens the drawer once the board has assembled; a run-start closes it.
  await startSampling(page);
}

async function ask(page: Page, prompt: string): Promise<void> {
  const input = page.locator('[data-region="ask"] input');
  await input.fill(prompt);
  await input.press("Enter");
}

// The `story` recording's replay, from its tool card. On a phone the card is further down the page,
// so the click is dispatched to the button itself.
async function replayStory(page: Page): Promise<void> {
  await page.locator('[data-region="tools"] [data-tool="get_about"]').dispatchEvent("click");
}

// Played to the end, and on until the answer line shows whole.
async function playedOut(page: Page): Promise<readonly Sample[]> {
  await expect(page.locator('main[data-region="board"]')).toHaveAttribute("data-run", "finished", {
    timeout: 60_000,
  });
  await expect(
    page.locator('[data-region="drawer"] #panel-answer .ans-line [data-part="typed"]'),
  ).toHaveCount(0, {
    timeout: 30_000,
  });
  return samplesOf(page);
}

// The run's frames: from its run-start (the first `running`) on.
function ofRun(samples: readonly Sample[]): readonly Sample[] {
  const start = samples.findIndex((sample) => sample.run === "running");
  expect(start).toBeGreaterThanOrEqual(0);
  return samples.slice(start);
}

function metaMs(meta: string): number | null {
  const match = /running · (\d+(?:\.\d+)?) (ms|s)$/.exec(meta);
  if (match === null) return null;
  return Number(match[1]) * (match[2] === "s" ? 1000 : 1);
}

// The checkpoints a replay passes and a live run must pass too.
function expectBoardFirst(run: readonly Sample[]): void {
  // The drawer stays closed while the run plays, so the answer does not open over the board.
  const openWhileRunning = run.filter((s) => s.run === "running" && s.drawer === "open");
  expect(
    openWhileRunning.length,
    `open while running from ${openWhileRunning[0]?.t ?? "-"} ms to ${openWhileRunning.at(-1)?.t ?? "-"} ms`,
  ).toBe(0);
  // The run's end opens it.
  expect(run.some((s) => s.run === "finished" && s.drawer === "open")).toBe(true);
}

function expectSteadyDrawer(run: readonly Sample[]): void {
  // Once open, the drawer keeps its height while the answer line types: the line takes its whole
  // text's room from the start.
  const opened = run.filter((s) => s.drawer === "open" && s.run === "finished");
  const heights = [...new Set(opened.map((s) => s.height))];
  const changes = opened
    .filter((s, index) => index > 0 && s.height !== opened[index - 1]?.height)
    .map(
      (s) =>
        `${s.height} at ${s.t} ms (${s.shown ?? "-"} typed, whole ${s.whole}, ${s.cards} cards)`,
    );
  expect(
    heights,
    `the open drawer from ${opened[0]?.t} ms: ${opened[0]?.height}, ${changes.join("; ")}`,
  ).toHaveLength(1);
  // The answer was still typing when the drawer opened, so the check is not vacuous.
  expect(opened.some((s) => !s.whole)).toBe(true);
}

function expectLanes(run: readonly Sample[]): void {
  // The timeline has every lane of the run when it ends. Later tool rows have no label.
  const last = run.at(-1);
  expect(last?.rows.split("|").filter((label) => label.length > 0)).toEqual([
    "gate",
    "context",
    "agent",
    "tools",
    "events",
  ]);
}

function expectClockForward(run: readonly Sample[]): void {
  // The meta line's clock never runs backwards while the run plays.
  let previous = -1;
  const backwards: string[] = [];
  for (const sample of run) {
    if (sample.run !== "running") continue;
    const ms = metaMs(sample.meta);
    if (ms === null) continue;
    // The meta line rounds to tenths of a second past one second.
    if (ms < previous - 50) backwards.push(`${sample.t}: ${previous} -> ${ms}`);
    previous = Math.max(previous, ms);
  }
  expect(backwards).toEqual([]);
}

// What the board shows, as a sequence of distinct frames: the order of its visible stages.
function stages(run: readonly Sample[]): string[] {
  const out: string[] = [];
  for (const s of run) {
    const key = [s.run, s.gate, s.agent, s.tools, s.cards, s.drawer].join(" ");
    if (out.at(-1) !== key) out.push(key);
  }
  return out;
}

test.describe("a live run that fails after its cards", () => {
  // The captured stream up to its second step, then either the run's own run-error or a cut with no
  // terminal event, which ends on the board's own run-error. Both open the drawer on Answer at the
  // error, not before.
  const firstCard = stream.arrivals.findIndex(({ line }) => line.includes('"type":"block"'));
  const secondStep = stream.arrivals.findIndex(
    ({ line }, index) => index > firstCard && line.includes('"type":"step-start"'),
  );
  const cut = stream.arrivals.slice(0, secondStep + 1);
  const last = cut.at(-1);
  const lastEvent = JSON.parse(last?.line ?? "{}") as { seq: number; atMs: number };
  const withError: Arrival[] = [
    ...cut,
    {
      at: (last?.at ?? 0) + 300,
      line: JSON.stringify({
        type: "run-error",
        seq: lastEvent.seq + 1,
        atMs: lastEvent.atMs + 300,
        message: "the model stopped answering",
      }),
    },
  ];

  for (const [name, arrivals] of [
    ["with the endpoint's run-error", withError],
    ["cut short", cut],
  ] as const) {
    test(`${name}, at 1440`, async ({ page }) => {
      test.setTimeout(90_000);
      await page.setViewportSize({ width: 1440, height: 900 });
      expect(firstCard).toBeGreaterThan(0);
      expect(secondStep).toBeGreaterThan(firstCard);
      await serveLive(page, arrivals);
      await open(page);
      await ask(page, stream.prompt);
      await expect(page.locator('main[data-region="board"]')).toHaveAttribute("data-run", "error", {
        timeout: 60_000,
      });
      const drawer = page.locator('[data-region="drawer"]');
      await expect(drawer).toHaveAttribute("data-drawer", "open");
      await expect(page.getByRole("tab", { name: "Answer" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(page.locator("#panel-answer .ans-line")).not.toBeEmpty();
      const run = ofRun(await samplesOf(page));
      expect(run.filter((s) => s.run === "running" && s.drawer === "open")).toEqual([]);
    });
  }
});

test.describe("a live run plays like a replay", () => {
  test("a key shows the rest of an answer that is still typing", async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await serveLive(page, stream.arrivals);
    await open(page);
    await ask(page, stream.prompt);
    // Pressed from the page, because the text is whole a moment after the run ends.
    const shown = await page.evaluate(
      () =>
        new Promise<{ before: boolean; after: boolean }>((resolve) => {
          const typing = (): boolean =>
            document.querySelector('#panel-answer .ans-line [data-part="typed"]') !== null;
          const frame = (): void => {
            const run = document.querySelector("main[data-region='board']");
            if (run?.getAttribute("data-run") !== "finished") {
              requestAnimationFrame(frame);
              return;
            }
            setTimeout(() => {
              const before = typing();
              document.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
              setTimeout(() => {
                resolve({ before, after: typing() });
              }, 50);
            }, 50);
          };
          frame();
        }),
    );
    expect(shown).toEqual({ before: true, after: false });
  });

  test("the model's own stream, at the pace it arrived, at 1440", async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    // The fixture's lines are the endpoint's own: every one is an event.
    expect(stream.arrivals.every(({ line }) => parseEventLine(line).ok)).toBe(true);
    await serveLive(page, stream.arrivals);
    await open(page);
    await ask(page, stream.prompt);
    const run = ofRun(await playedOut(page));
    expectBoardFirst(run);
    expectSteadyDrawer(run);
    expectLanes(run);
    expectClockForward(run);
  });

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 820, height: 1180 },
  ]) {
    test(`a slower model's stream in bursts, against the recording's replay, at ${viewport.width}`, async ({
      page,
    }) => {
      test.setTimeout(150_000);
      await page.setViewportSize(viewport);
      const recorded = story();
      await serveLive(page, bursts(recorded.events, recorded.prompt, 3));
      await open(page);
      await ask(page, recorded.prompt);
      const live = ofRun(await playedOut(page));
      expectBoardFirst(live);
      expectSteadyDrawer(live);
      expectLanes(live);
      expectClockForward(live);

      // The replay of the same recording, from its tool card, on a fresh page.
      await open(page);
      await replayStory(page);
      const replay = ofRun(await playedOut(page));
      expectBoardFirst(replay);
      expectSteadyDrawer(replay);
      // The same stages in the same order: the live run is the replay's choreography.
      expect(stages(live)).toEqual(stages(replay));
    });
  }

  test.describe("under reduced motion", () => {
    test.use({ reducedMotion: "reduce" });

    test("the drawer still waits for the run's end, at 1440", async ({ page }) => {
      test.setTimeout(90_000);
      await page.setViewportSize({ width: 1440, height: 900 });
      await serveLive(page, stream.arrivals);
      await open(page);
      await ask(page, stream.prompt);
      await expect(page.locator('main[data-region="board"]')).toHaveAttribute(
        "data-run",
        "finished",
        { timeout: 60_000 },
      );
      // Nothing types here, so the end of the run needs a frame or two to be sampled.
      await page.waitForTimeout(200);
      expectBoardFirst(ofRun(await samplesOf(page)));
    });
  });

  test("at 390 the live run's stages are the replay's", async ({ page }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const recorded = story();
    await serveLive(page, bursts(recorded.events, recorded.prompt, 3));
    await open(page);
    await ask(page, recorded.prompt);
    const live = ofRun(await playedOut(page));
    await open(page);
    await replayStory(page);
    const replay = ofRun(await playedOut(page));
    expect(stages(live)).toEqual(stages(replay));
  });
});
