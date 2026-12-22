import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import type { Route } from "@playwright/test";
import { expect, type Page, test } from "./helpers/boot-seen";
import config from "../sample-site/agent.config";
import { type AgentEvent, TraceSchema } from "@/lib/schema";

// The ask box with live mode on, with `/api/agent` answered by the test as the route would. Most
// tests open `/?live=on`, a test build's switch, so they do not depend on the config; the last
// group opens `/` as committed. BotID's challenge script is stubbed as in `contact.spec.ts`.

const fit = TraceSchema.parse(
  JSON.parse(readFileSync(new URL("../fixtures/fit-run.json", import.meta.url), "utf8")),
);
const live = config.ui.ask.live;
const ask = '[data-region="ask"]';
const board = 'main[data-region="board"]';
const badge = '[data-part="replay-badge"]';
const hint = `${ask} .ask__hint`;
const pane = '[data-region="drawer"] #panel-trace';
const QUESTION = "What kind of systems has Robin architected?";

// The events the server would stream for `prompt`: a live run-start with no query, then the
// recorded run's events unchanged.
function liveEvents(prompt: string): AgentEvent[] {
  return fit.events.map((event) =>
    event.type === "run-start"
      ? { ...event, runId: "live-run", mode: "live", queryId: null, prompt }
      : event,
  );
}

const ndjson = (lines: readonly unknown[]): string =>
  lines.map((line) => `${typeof line === "string" ? line : JSON.stringify(line)}\n`).join("");

function streamed(route: Route, body: string): Promise<void> {
  return route.fulfill({
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
    },
    body,
  });
}

function refusal(
  route: Route,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<void> {
  return route.fulfill({
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
    body: JSON.stringify(body),
  });
}

async function hydrated(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const input = document.querySelector('[data-region="ask"] input');
    return input !== null && Object.keys(input).some((key) => key.startsWith("__reactProps"));
  });
}

const STUB_CHALLENGE = { b: 1, v: "e2e", e: "", d: 0 };

async function stubBotIdChallenge(page: Page): Promise<void> {
  await page.route(/\/a-4-a\/c\.js(\?|$)/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/javascript",
      body: `window.V_C.push(${JSON.stringify(STUB_CHALLENGE)});`,
    }),
  );
}

async function openLive(page: Page): Promise<void> {
  await stubBotIdChallenge(page);
  await page.goto("/?live=on");
  await hydrated(page);
}

async function askQuestion(page: Page, text: string): Promise<void> {
  const input = page.locator(`${ask} input`);
  await input.fill(text);
  await input.press("Enter");
}

async function traceJson(page: Page): Promise<unknown[]> {
  await page.getByRole("button", { name: config.ui.trace.views.json }).click();
  const text = (await page.locator(`${pane} pre.json`).textContent()) ?? "";
  return text.split("\n").map((line): unknown => JSON.parse(line));
}

// The fields a replay and a live run of the same events cannot share: who started it and how.
function runFields(value: unknown): unknown {
  if (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    value.type === "run-start"
  ) {
    const {
      runId: _runId,
      mode: _mode,
      queryId: _queryId,
      prompt: _prompt,
      ...rest
    } = value as Record<string, unknown>;
    return rest;
  }
  return value;
}

test.describe("live mode on, at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("a free question plays live on the board with a replay's events, and no REPLAY", async ({
    page,
  }) => {
    // Two paced runs of `fit-run`, the live one and its replay.
    test.setTimeout(90_000);
    const bodies: unknown[] = [];
    const human: (string | null)[] = [];
    await page.route("**/api/agent", async (route) => {
      bodies.push(route.request().postDataJSON());
      human.push(route.request().headers()["x-is-human"] ?? null);
      await streamed(route, ndjson(liveEvents(QUESTION)));
    });
    await openLive(page);
    await askQuestion(page, `  ${QUESTION} `);
    await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 30_000 });
    expect(bodies).toEqual([{ prompt: QUESTION }]);
    // The build registered the route with BotID: the wrapped fetch attached the challenge.
    expect(human.map((value) => JSON.parse(value ?? "null"))).toEqual([STUB_CHALLENGE]);
    await expect(page.locator(badge)).toHaveText("LIVE");
    await expect(page.locator(badge)).not.toContainText(config.ui.top.badge);
    await expect(page.locator(`${ask} input`)).toHaveValue("");
    await expect(page.locator(hint)).toHaveCount(0);
    // The Trace tab holds exactly the streamed events.
    await page.locator("#tab-trace").click();
    const liveTrace = await traceJson(page);
    expect(liveTrace).toEqual(JSON.parse(JSON.stringify(liveEvents(QUESTION))));

    // The same run replayed from its chip shows the same events.
    await page.locator(`${ask} [data-chip-id="work"]`).click();
    // The board left the live run's end before it can reach the replay's.
    await expect(page.locator(board)).toHaveAttribute("data-run", "running");
    await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 30_000 });
    await expect(page.locator(badge)).toContainText(config.ui.top.badge);
    await page.locator("#tab-trace").click();
    const replayTrace = await traceJson(page);
    expect(replayTrace.map(runFields)).toEqual(liveTrace.map(runFields));
  });

  // Each card lands once, although the pane moves from the answer to the error with the cards
  // already in it.
  test("a live run that fails after its cards keeps them, as its replay does", async ({ page }) => {
    test.setTimeout(60_000);
    const failing = TraceSchema.parse(
      JSON.parse(
        readFileSync(new URL("../fixtures/error-after-cards-run.json", import.meta.url), "utf8"),
      ),
    );
    const events = failing.events.map((event) =>
      event.type === "run-start"
        ? { ...event, runId: "live-run", mode: "live" as const, queryId: null, prompt: QUESTION }
        : event,
    );
    const error = events.at(-1);
    if (error?.type !== "run-error") throw new Error("the fixture ends on its run-error");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.addInitScript(() => {
      const landings: string[] = [];
      Reflect.set(window, "__landings", landings);
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (keyframes, options) {
        if (typeof options === "object" && options.id === "card-land") {
          landings.push(this.getAttribute("data-card") ?? "");
        }
        return animate.call(this, keyframes, options);
      };
    });
    await page.route("**/api/agent", (route) => streamed(route, ndjson(events)));
    await openLive(page);
    await askQuestion(page, QUESTION);
    // The cards arrive while the run plays, before its error.
    await expect(page.locator(board)).toHaveAttribute("data-run", "running");
    await expect(page.locator(board)).toHaveAttribute("data-run", "error", { timeout: 30_000 });
    await expect(page.locator('[data-region="drawer"]')).toHaveAttribute("data-drawer", "open");

    const answer = '[data-region="drawer"] #panel-answer';
    const shown = async () => ({
      kicker: await page.locator(`${answer} .ans-k`).textContent(),
      cards: await page
        .locator(`${answer} article.card`)
        .evaluateAll((all) => all.map((card) => `${card.dataset.card} ${card.dataset.tool}`)),
      line: await page.locator(`${answer} .ans-line`).allTextContents(),
      chips: await page
        .locator(`${answer} .follow [data-chip-id]`)
        .evaluateAll((all) => all.map((chip) => chip.dataset.chipId)),
    });
    const blocks = events.flatMap((event) => (event.type === "block" ? [event.block.card] : []));
    const live = await shown();
    expect(live).toMatchObject({
      kicker: config.ui.answer.error,
      line: [error.message],
      chips: config.ui.ask.chips,
    });
    expect(live.cards.map((card) => card.split(" ")[0])).toEqual(blocks);
    expect(await page.evaluate((): unknown => Reflect.get(window, "__landings"))).toEqual(blocks);
    await expect(
      page.locator('[data-part="live-region"] p').filter({ hasText: error.message }),
    ).toHaveCount(1);

    // The same events replayed through the state route show the same pane.
    await page.goto("/?state=answer&fixture=error-after-cards-run");
    await expect(page.locator(board)).toHaveAttribute("data-run", "error");
    expect(await shown()).toEqual(live);
  });

  test("the badge reads LIVE while the live run plays, at every width", async ({ page }) => {
    await page.route("**/api/agent", (route) => streamed(route, ndjson(liveEvents(QUESTION))));
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 820, height: 1180 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await openLive(page);
      await askQuestion(page, QUESTION);
      await expect(page.locator(board)).toHaveAttribute("data-run", "running");
      await expect(page.locator(badge)).toBeVisible();
      await expect(page.locator(badge)).toHaveText("LIVE");
    }
  });

  const refusals: {
    name: string;
    answer: (route: Route) => Promise<void>;
    says: string;
  }[] = [
    {
      name: "503 live-off",
      answer: (route) =>
        refusal(route, 503, { error: "live-off", message: "Live mode is off: no model key." }),
      says: config.ui.ask.liveOff,
    },
    {
      name: "200 resting",
      answer: (route) =>
        refusal(route, 200, { error: "resting", message: "Live mode is resting until tomorrow." }),
      says: live.resting,
    },
    {
      name: "429 rate-limited with Retry-After",
      answer: (route) =>
        refusal(
          route,
          429,
          { error: "rate-limited", message: "Too many live questions from here." },
          { "Retry-After": "241" },
        ),
      says: live.rateLimited.replace("{minutes}", "5"),
    },
    {
      name: "429 rate-limited without Retry-After",
      answer: (route) =>
        refusal(route, 429, { error: "rate-limited", message: "Too many live questions." }),
      says: live.rateLimitedLater,
    },
    {
      name: "400 bad-request",
      answer: (route) =>
        refusal(route, 400, {
          error: "bad-request",
          field: "prompt",
          message: "The body must be { prompt }.",
        }),
      says: `${live.refused} (HTTP 400, prompt).`,
    },
    {
      name: "a 502 the page cannot read",
      answer: (route) =>
        route.fulfill({ status: 502, contentType: "text/html", body: "<h1>Bad gateway</h1>" }),
      says: `${live.unreadable} (HTTP 502).`,
    },
    {
      name: "a network failure",
      answer: (route) => route.abort("failed"),
      says: live.unreachable,
    },
  ];

  for (const { name, answer, says } of refusals) {
    test(`${name}: the box says so, keeps the text, and the chips still play`, async ({ page }) => {
      await page.route("**/api/agent", answer);
      await openLive(page);
      const input = page.locator(`${ask} input`);
      await askQuestion(page, QUESTION);
      await expect(page.locator(hint)).toHaveText(says);
      expect(await page.locator(hint).getAttribute("id")).toBe(
        await input.getAttribute("aria-describedby"),
      );
      await expect(input).toHaveValue(QUESTION);
      // A refusal starts nothing on the board.
      await expect(page.locator(board)).toHaveAttribute("data-run", "idle");
      await expect(page.locator('[data-part="live-region"] p')).toHaveText([says]);
      await page.locator(`${ask} [data-chip-id="work"]`).click();
      await expect(page.locator(board)).toHaveAttribute("data-run", "finished", {
        timeout: 30_000,
      });
      await expect(page.locator(badge)).toContainText(config.ui.top.badge);
      // The notice goes when the box changes.
      await input.press("!");
      await expect(page.locator(hint)).toHaveCount(0);
    });
  }

  test("the build's own route, with LIVE_AGENT off, answers live-off and the box says so", async ({
    page,
  }) => {
    const statuses: number[] = [];
    page.on("response", (response) => {
      if (new URL(response.url()).pathname === "/api/agent") statuses.push(response.status());
    });
    await openLive(page);
    await askQuestion(page, QUESTION);
    await expect(page.locator(hint)).toHaveText(config.ui.ask.liveOff);
    expect(statuses).toEqual([503]);
  });

  test("a second question while one is in flight makes no request and says so", async ({
    page,
  }) => {
    let calls = 0;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/agent", async (route) => {
      calls += 1;
      await held;
      await streamed(route, ndjson(liveEvents(QUESTION)));
    });
    await openLive(page);
    await askQuestion(page, QUESTION);
    await expect.poll(() => calls).toBe(1);
    await askQuestion(page, "And what else?");
    await expect(page.locator(hint)).toHaveText(live.busy);
    // The box keeps the second question; nothing else was sent.
    await expect(page.locator(`${ask} input`)).toHaveValue("And what else?");
    release();
    await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 30_000 });
    expect(calls).toBe(1);
    // The question in flight has ended, so `busy` is no longer true and goes.
    await expect(page.locator(hint)).toHaveCount(0);
    await page.locator(`${ask} input`).press("Enter");
    await expect.poll(() => calls).toBe(2);
  });

  test("lines of the stream that are not events are counted under the box, not shown", async ({
    page,
  }) => {
    const events = liveEvents(QUESTION);
    const lines: unknown[] = [...events];
    lines.splice(3, 0, "not an event", '{"type":"nonsense"}');
    await page.route("**/api/agent", (route) => streamed(route, ndjson(lines)));
    await openLive(page);
    await askQuestion(page, QUESTION);
    await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 30_000 });
    await expect(page.locator(hint)).toHaveText(live.dropped.replace("{count}", "2"));
    await page.locator("#tab-trace").click();
    expect(await traceJson(page)).toEqual(JSON.parse(JSON.stringify(events)));
    // A newer run takes it away.
    await page.locator(`${ask} [data-chip-id="work"]`).click();
    await expect(page.locator(hint)).toHaveCount(0);
  });

  test("a chip clicked while the server has not answered aborts the request", async ({ page }) => {
    let aborted = false;
    await page.route("**/api/agent", async (route) => {
      // Never answered: the request waits until the page aborts it.
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      await route.fulfill({ status: 503, body: "{}" }).catch(() => {
        aborted = true;
      });
    });
    page.on("requestfailed", (request) => {
      if (new URL(request.url()).pathname === "/api/agent") aborted = true;
    });
    await openLive(page);
    await askQuestion(page, QUESTION);
    await page.locator(`${ask} [data-chip-id="work"]`).click();
    await expect.poll(() => aborted, { timeout: 10_000 }).toBe(true);
    await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 30_000 });
    await expect(page.locator(hint)).toHaveCount(0);
  });

  // A recorded run that stops a live run cancels it, so the live run's dropped lines say nothing
  // under the new run. The contact chip plays at once, so its run-start lands before the stopped
  // live run settles.
  test("a recorded run started while the live run plays leaves no dropped-lines note", async ({
    page,
  }) => {
    const lines: unknown[] = ["not an event", ...liveEvents(QUESTION)];
    await page.route("**/api/agent", (route) => streamed(route, ndjson(lines)));
    await openLive(page);
    await askQuestion(page, QUESTION);
    await expect(page.locator(badge)).toHaveText("LIVE");
    await page.locator(`${ask} [data-chip-id="contact"]`).click();
    await expect(page.locator(board)).toHaveAttribute("data-run", "awaiting-approval", {
      timeout: 30_000,
    });
    await expect(page.locator(hint)).toHaveCount(0);
  });

  // `/replay` and the brand abort a live question still waiting for the server, so its run never
  // plays over the boot.
  for (const [name, replay] of [
    [
      "/replay",
      async (page: Page) => {
        await askQuestion(page, "/replay");
      },
    ],
    [
      "the brand",
      async (page: Page) => {
        await page.locator('[data-region="top-bar"] .brand').click();
      },
    ],
  ] as const) {
    test(`${name} while a question waits for the server aborts it, and nothing live plays`, async ({
      page,
    }) => {
      let aborted = false;
      let calls = 0;
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route("**/api/agent", async (route) => {
        calls += 1;
        await held;
        await streamed(route, ndjson(liveEvents(QUESTION))).catch(() => {
          aborted = true;
        });
      });
      page.on("requestfailed", (request) => {
        if (new URL(request.url()).pathname === "/api/agent") aborted = true;
      });
      await openLive(page);
      await askQuestion(page, QUESTION);
      // The request has reached the server, which has not answered (BotID's wrapped fetch loads
      // its challenge first, so the request is sent a moment after the Enter).
      await expect.poll(() => calls).toBe(1);
      await replay(page);
      await expect(page.locator('[data-region="boot"]')).toHaveAttribute("data-phase", "play");
      await expect.poll(() => aborted, { timeout: 10_000 }).toBe(true);
      release();
      await expect(page.locator('[data-region="boot"]')).toBeHidden({ timeout: 10_000 });
      await page.waitForTimeout(500);
      await expect(page.locator(board)).toHaveAttribute("data-run", "idle");
      await expect(page.locator(hint)).toHaveCount(0);
    });
  }

  // A refusal belongs to the question it answered.
  test("a refusal that arrives once the box holds another question is not shown", async ({
    page,
  }) => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    await page.route("**/api/agent", async (route) => {
      calls += 1;
      await held;
      await refusal(
        route,
        429,
        { error: "rate-limited", message: "Too many." },
        { "Retry-After": "241" },
      );
    });
    await openLive(page);
    await askQuestion(page, QUESTION);
    await expect.poll(() => calls).toBe(1);
    await askQuestion(page, "And what else?");
    await expect(page.locator(hint)).toHaveText(live.busy);
    release();
    // The first question has ended: its refusal is not the second's, and busy is no longer true.
    await expect(page.locator(hint)).toHaveCount(0);
    await page.waitForTimeout(300);
    await expect(page.locator(hint)).toHaveCount(0);
    await expect(page.locator(`${ask} input`)).toHaveValue("And what else?");
    expect(calls).toBe(1);
  });

  test("axe finds nothing serious in the ask region with a notice", async ({ page }) => {
    await page.route("**/api/agent", (route) =>
      refusal(
        route,
        429,
        { error: "rate-limited", message: "Too many." },
        { "Retry-After": "600" },
      ),
    );
    await openLive(page);
    await askQuestion(page, QUESTION);
    await expect(page.locator(hint)).toBeVisible();
    const result = await new AxeBuilder({ page }).include(ask).analyze();
    expect(
      result.violations.filter((v) => v.impact === "serious" || v.impact === "critical"),
    ).toEqual([]);
  });
});

// The committed config has live prompts on, so `/` posts a free question without a switch.
// `?live=off` turns live mode off in a test build only.
test.describe("live mode as committed, at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  async function openCommitted(page: Page, path = "/"): Promise<void> {
    await stubBotIdChallenge(page);
    await page.goto(path);
    await hydrated(page);
  }

  const committedRefusals: {
    name: string;
    answer: (route: Route) => Promise<void>;
    says: string;
  }[] = [
    {
      name: "200 resting",
      answer: (route) =>
        refusal(route, 200, { error: "resting", message: "Live mode is resting until tomorrow." }),
      says: live.resting,
    },
    {
      name: "429 rate-limited with Retry-After",
      answer: (route) =>
        refusal(
          route,
          429,
          { error: "rate-limited", message: "Too many live questions from here." },
          { "Retry-After": "600" },
        ),
      says: live.rateLimited.replace("{minutes}", "10"),
    },
  ];

  for (const { name, answer, says } of committedRefusals) {
    test(`without a switch, ${name}: the box says so and the chips still play`, async ({
      page,
    }) => {
      const posted: (string | null)[] = [];
      await page.route("**/api/agent", (route) => {
        posted.push(route.request().postData());
        return answer(route);
      });
      await openCommitted(page);
      const input = page.locator(`${ask} input`);
      await askQuestion(page, QUESTION);
      await expect(page.locator(hint)).toHaveText(says);
      expect(posted).toEqual([JSON.stringify({ prompt: QUESTION })]);
      await expect(input).toHaveValue(QUESTION);
      await expect(page.locator(board)).toHaveAttribute("data-run", "idle");
      // Every suggestion chip is still there, and one still plays its recorded run as a REPLAY.
      expect(
        await page
          .locator(`${ask} [data-chip-id]`)
          .evaluateAll((chips) => chips.map((chip) => chip.getAttribute("data-chip-id"))),
      ).toEqual(config.ui.ask.chips);
      await page.locator(`${ask} [data-chip-id="work"]`).click();
      await expect(page.locator(board)).toHaveAttribute("data-run", "finished", {
        timeout: 30_000,
      });
      await expect(page.locator(badge)).toContainText(config.ui.top.badge);
      expect(posted).toHaveLength(1);
    });
  }

  test("without a switch, the build's own route, with LIVE_AGENT off, answers live-off", async ({
    page,
  }) => {
    const statuses: number[] = [];
    page.on("response", (response) => {
      if (new URL(response.url()).pathname === "/api/agent") statuses.push(response.status());
    });
    await openCommitted(page);
    await askQuestion(page, QUESTION);
    await expect(page.locator(hint)).toHaveText(config.ui.ask.liveOff);
    expect(statuses).toEqual([503]);
  });

  test("with ?live=off a question posts nothing and shows the live-off hint", async ({ page }) => {
    let calls = 0;
    await page.route("**/api/agent", async (route) => {
      calls += 1;
      await route.abort();
    });
    await openCommitted(page, "/?live=off");
    await askQuestion(page, QUESTION);
    await expect(page.locator(hint)).toHaveText(config.ui.ask.liveOff);
    await page.waitForTimeout(300);
    expect(calls).toBe(0);
    await expect(page.locator(board)).toHaveAttribute("data-run", "idle");
  });
});
