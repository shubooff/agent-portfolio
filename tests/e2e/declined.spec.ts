import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import type { Route } from "@playwright/test";
import { expect, type Page, test } from "./helpers/boot-seen";
import config from "../sample-site/agent.config";
import { type AgentEvent, TraceSchema } from "@/lib/schema";

// A run the model's provider declines (the AI SDK's `content-filter`) reads as a refusal, not as an
// answer. The same events, played as a replay and as a live run whose stream the test serves, must
// show the same words. BotID's challenge script is stubbed as in `live-ask.spec.ts`.

const declined = TraceSchema.parse(
  JSON.parse(readFileSync(new URL("../fixtures/declined-run.json", import.meta.url), "utf8")),
);
const PROMPT = declined.prompt;
const evaluation = declined.events.find((event) => event.type === "eval-result");
const completion =
  evaluation?.type === "eval-result"
    ? evaluation.checks.find((check) => check.name === "completion")
    : undefined;
if (completion === undefined) throw new Error("declined-run carries its completion check");

const board = 'main[data-region="board"]';
const answer = '[data-region="drawer"] #panel-answer';
const words = config.ui.answer;
const STATUS = `declined · completion: ${completion.detail}`;

type Sample = { readonly run: string | null; readonly status: string | null };
type Sampled = { __statusSamples?: Sample[] };

// Records the board's run status and the status line at every change of either, so a test can read
// what the page said between two events.
async function sampleStatus(page: Page): Promise<void> {
  await page.evaluate(
    ({ boardSelector }) => {
      const list: Sample[] = [];
      (window as Sampled).__statusSamples = list;
      const record = () => {
        const sample = {
          run: document.querySelector(boardSelector)?.getAttribute("data-run") ?? null,
          status:
            document.querySelector('[data-part="drawer-status"]')?.textContent?.trim() ?? null,
        };
        const last = list.at(-1);
        if (last?.run !== sample.run || last?.status !== sample.status) list.push(sample);
      };
      record();
      new MutationObserver(record).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["data-run"],
      });
    },
    { boardSelector: board },
  );
}

async function samples(page: Page): Promise<Sample[]> {
  return page.evaluate(() => (window as Sampled).__statusSamples ?? []);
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

// The events the server would stream for the typed question: a live run-start with no query, then
// the recorded refusal's events unchanged.
function liveEvents(): AgentEvent[] {
  return declined.events.map((event) =>
    event.type === "run-start"
      ? { ...event, runId: "live-run", mode: "live", queryId: null, prompt: PROMPT }
      : event,
  );
}

function streamed(route: Route, events: readonly AgentEvent[]): Promise<void> {
  return route.fulfill({
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
    },
    body: events.map((event) => `${JSON.stringify(event)}\n`).join(""),
  });
}

// What the page says about the finished run.
async function shown(page: Page): Promise<unknown> {
  return {
    run: await page.locator(board).getAttribute("data-run"),
    label: await page.locator('[data-part="run-state"]').getAttribute("data-s"),
    labelText: (await page.locator('[data-part="run-state"]').textContent())?.trim(),
    status: (await page.locator('[data-part="drawer-status"]').textContent())?.trim(),
    kicker: await page.locator(`${answer} .ans-k`).textContent(),
    heading: await page.locator(`${answer} .ans-t`).textContent(),
    lines: await page.locator(`${answer} .ans-line`).allTextContents(),
    checks: await page.locator(`${answer} .ans-checks li`).allTextContents(),
    cards: await page.locator(`${answer} article.card`).count(),
    chips: await page
      .locator(`${answer} .follow [data-chip-id]`)
      .evaluateAll((all) => all.map((chip) => chip.dataset.chipId)),
  };
}

const EXPECTED = {
  run: "finished",
  label: "done",
  labelText: "declined",
  status: STATUS,
  kicker: words.declined,
  heading: PROMPT,
  lines: [words.declinedLine],
  checks: [`completion ${completion.detail}`],
  cards: 0,
  chips: config.ui.ask.chips,
};

test.describe("a run the model declined", () => {
  test("its replay says declined on the top bar, the status line and the Answer tab", async ({
    page,
  }) => {
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto("/?state=answer&fixture=declined-run");
      await expect(page.locator(board)).toHaveAttribute("data-run", "finished");
      await expect(page.locator(`${answer} .ans-k`)).toHaveText(words.declined);
      expect(await shown(page), `${viewport.width}`).toEqual(EXPECTED);
      // Nothing on the page calls the run answered or ungrounded.
      await expect(page.locator('[data-part="run-state"]')).not.toContainText("answered");
      await expect(page.locator('[data-part="drawer-status"]')).not.toContainText("ungrounded");
    }
    const axe = await new AxeBuilder({ page }).include(answer).analyze();
    expect(axe.violations).toEqual([]);
  });

  test("a live run the provider declines shows the same, and the live region says it", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route("**/api/agent", (route) => streamed(route, liveEvents()));
    await stubBotIdChallenge(page);
    await page.goto("/?live=on");
    await page.waitForFunction(() => {
      const input = document.querySelector('[data-region="ask"] input');
      return input !== null && Object.keys(input).some((key) => key.startsWith("__reactProps"));
    });
    await sampleStatus(page);
    const input = page.locator('[data-region="ask"] input');
    await input.fill(PROMPT);
    await input.press("Enter");
    await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 30_000 });
    await expect(page.locator('[data-part="replay-badge"]')).toHaveText("LIVE");
    // Before `run-finish` the status line already says declined, and it never read ungrounded.
    const seen = await samples(page);
    expect(seen.filter((one) => one.status?.includes("ungrounded"))).toEqual([]);
    expect(seen).toContainEqual({ run: "running", status: STATUS });
    expect(seen.at(-1)).toEqual({ run: "finished", status: STATUS });
    await expect(page.locator(`${answer} .ans-k`)).toHaveText(words.declined);
    const live = await shown(page);
    expect(live).toEqual(EXPECTED);
    await expect(
      page.locator('[data-part="live-region"] p').filter({ hasText: STATUS }),
    ).toHaveCount(1);

    // The same events replayed through the state route show the same page.
    await page.goto("/?state=answer&fixture=declined-run");
    await expect(page.locator(board)).toHaveAttribute("data-run", "finished");
    await expect(page.locator(`${answer} .ans-k`)).toHaveText(words.declined);
    expect(await shown(page)).toEqual(live);
  });

  test("/e2e/states draws the declined label and Answer tab from the same run", async ({
    page,
  }) => {
    await page.goto("/e2e/states");
    const sheet = page.getByTestId("states");
    await expect(
      sheet.locator('[data-state="done · declined"] [data-part="run-state"][data-s="done"]'),
    ).toHaveText("declined");
    const pane = sheet.locator('[data-state="declined"] [data-region="drawer"]');
    await expect(pane.locator(".ans-k")).toHaveText(words.declined);
    await expect(pane.locator(".ans-line")).toHaveText(words.declinedLine);
    await expect(pane.locator(".ans-checks li")).toHaveText(`completion ${completion.detail}`);
    await expect(pane.locator("article.card")).toHaveCount(0);
  });
});
