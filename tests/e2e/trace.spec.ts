import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "./helpers/boot-seen";
import config from "../sample-site/agent.config";
import { loopWords, runAnnouncements } from "@/lib/run/announce";
import { reduceAll } from "@/lib/run/reducer";
import { initialState } from "@/lib/run/state";
import { traceRow } from "@/lib/run/trace";
import { type AgentEvent, TraceSchema } from "@/lib/schema";

// The Trace tab and the page's one live region. Expected rows and announcements are computed from
// the fixture's events by the same pure functions the page uses.

const fit = TraceSchema.parse(
  JSON.parse(readFileSync(new URL("../fixtures/fit-run.json", import.meta.url), "utf8")),
);
const events: readonly AgentEvent[] = fit.events;
const words = { loop: loopWords(config.ui.agent.loop), approval: config.ui.live.approval };
const expectedAnnouncements = runAnnouncements(
  reduceAll(initialState(), events).events,
  words,
).texts;

const DESKTOP = { width: 1440, height: 900 };
const pane = '[data-region="drawer"] #panel-trace';
const region = '[data-part="live-region"]';

// The player adds a play number to run-start's runId; every other field is as recorded.
function unstamp(value: unknown): unknown {
  if (typeof value === "object" && value !== null && "type" in value && "runId" in value) {
    const { runId } = value;
    if (value.type === "run-start" && typeof runId === "string") {
      return { ...value, runId: runId.replace(/#\d+$/, "") };
    }
  }
  return value;
}

async function rows(page: Page): Promise<{ t: string; type: string; detail: string }[]> {
  return page.locator(`${pane} .tlist li`).evaluateAll((items) =>
    items.map((item) => ({
      t: item.querySelector("span")?.textContent ?? "",
      type: item.querySelector("b")?.textContent ?? "",
      detail: item.querySelector("p")?.textContent ?? "",
    })),
  );
}

test.describe("the Trace tab of the trace state", () => {
  test.use({ viewport: DESKTOP });

  test("opens on the raw JSON: one line per event, each the event itself, and the count", async ({
    page,
  }) => {
    await page.goto("/?state=trace");
    const json = page.locator(`${pane} pre.json`);
    await expect(json).toBeVisible();
    await expect(page.locator(`${pane} .tlist`)).toBeHidden();
    await expect(page.locator(`${pane} [data-tv="json"]`)).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(`${pane} [data-tv="events"]`)).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect(page.locator("#tab-trace span")).toHaveText(String(events.length));

    const lines = (await json.textContent())?.split("\n") ?? [];
    expect(lines).toHaveLength(events.length);
    lines.forEach((line, index) => {
      const parsed: unknown = JSON.parse(line);
      expect(unstamp(parsed)).toEqual(JSON.parse(JSON.stringify(events[index])));
      expect(Object.keys(parsed as object).slice(0, 3)).toEqual(["seq", "atMs", "type"]);
    });
    // No signal colour on the JSON: every span has a text token's colour.
    const colours = await json
      .locator("span")
      .evaluateAll((spans) => [...new Set(spans.map((span) => getComputedStyle(span).color))]);
    const allowed = await page.evaluate(() => {
      const probe = document.createElement("i");
      document.body.append(probe);
      const read = (token: string): string => {
        probe.style.color = `var(${token})`;
        return getComputedStyle(probe).color;
      };
      const out = [read("--color-text-muted"), read("--color-text-primary")];
      probe.remove();
      return out;
    });
    for (const colour of colours) expect(allowed).toContain(colour);
  });

  test("lists every event in seq order with its atMs, type and fields, then the totals", async ({
    page,
  }) => {
    await page.goto("/?state=trace");
    await page.locator(`${pane} [data-tv="events"]`).click();
    await expect(page.locator(`${pane} .tlist`)).toBeVisible();
    await expect(page.locator(`${pane} pre.json`)).toBeHidden();
    await expect(page.locator(`${pane} [data-tv="events"]`)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const expected = events.map(traceRow).map(({ t, type, detail }) => ({ t, type, detail }));
    expect(await rows(page)).toEqual(expected);
    await expect(page.locator(`${pane} .tlist li`)).toHaveCount(
      Number(await page.locator("#tab-trace span").textContent()),
    );

    const totals = await page
      .locator(`${pane} .totals`)
      .evaluate((list) => [...list.children].map((child) => [child.tagName, child.textContent]));
    expect(totals).toEqual([
      ["DT", "inputTokens"],
      ["DD", "8700"],
      ["DT", "outputTokens"],
      ["DD", ""],
      ["DT", "steps"],
      ["DD", "3"],
      ["DT", "finishReason"],
      ["DD", "stop"],
      ["DT", "totalMs"],
      ["DD", "6080"],
    ]);
    await expect(page.locator(`${pane} .empty`)).toBeHidden();
    await expect(page.locator(`${pane} [data-part="trace-dropped"]`)).toHaveCount(0);
  });

  test("switches views from the keyboard, the pressed state following", async ({ page }) => {
    await page.goto("/?state=trace");
    const eventsButton = page.locator(`${pane} [data-tv="events"]`);
    const jsonButton = page.locator(`${pane} [data-tv="json"]`);
    await expect(eventsButton).toBeVisible();
    // From the Trace tab, Tab reaches the view buttons (past the drawer's toggle).
    await page.locator("#tab-trace").focus();
    let reached = false;
    for (let press = 0; press < 4 && !reached; press += 1) {
      await page.keyboard.press("Tab");
      reached = await eventsButton.evaluate((button) => button === document.activeElement);
    }
    expect(reached).toBe(true);
    await page.keyboard.press("Enter");
    await expect(eventsButton).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(`${pane} .tlist`)).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(jsonButton).toBeFocused();
    await page.keyboard.press("Space");
    await expect(jsonButton).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(`${pane} pre.json`)).toBeVisible();
  });

  test("has no axe violations in either view", async ({ page }) => {
    await page.goto("/?state=trace");
    await expect(page.locator(`${pane} pre.json`)).toBeVisible();
    const json = await new AxeBuilder({ page }).include(pane).analyze();
    expect(json.violations).toEqual([]);
    await page.locator(`${pane} [data-tv="events"]`).click();
    const list = await new AxeBuilder({ page }).include(pane).analyze();
    expect(list.violations).toEqual([]);
  });

  test("under reduced motion shows the same trace and runs no animation in the pane", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/?state=trace");
    await page.locator(`${pane} [data-tv="events"]`).click();
    expect(await rows(page)).toHaveLength(events.length);
    const running = await page
      .locator(pane)
      .evaluate((element) => element.getAnimations({ subtree: true }).length);
    expect(running).toBe(0);
  });
});

test("at 390 the trace list is the run log in the flow, one row per event", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?state=trace");
  await page.locator(`${pane} [data-tv="events"]`).click();
  await expect(page.locator(`${pane} .tlist li`)).toHaveCount(events.length);
  const columns = await page
    .locator(`${pane} .tlist li`)
    .first()
    .evaluate((item) => getComputedStyle(item).gridTemplateColumns.split(" ").length);
  expect(columns).toBe(2);
});

test.describe("before a run", () => {
  test.use({ viewport: DESKTOP });

  test("the Trace tab says the config's sentence and lists nothing", async ({ page }) => {
    await page.goto("/");
    await page.locator("#tab-trace").click();
    await expect(page.locator(`${pane} .empty`)).toHaveText(config.ui.trace.empty);
    await expect(page.locator(`${pane} .tlist li`)).toHaveCount(0);
    await expect(page.locator(`${pane} .totals`)).toHaveCount(0);
    await expect(page.locator("#tab-trace span")).toHaveText("0");
  });
});

// The live region's DOM mutations stand in for a screen reader, which cannot run here: a polite
// region announces what is added to it, so each text added once is each text heard once.
async function recordRegion(page: Page): Promise<void> {
  await page.addInitScript((selector: string) => {
    const added: string[] = [];
    const other: string[] = [];
    Object.assign(window, { __live: { added, other } });
    new MutationObserver((records) => {
      for (const record of records) {
        const target =
          record.target instanceof Element ? record.target : record.target.parentElement;
        if (target?.closest(selector) === null || target === null) continue;
        if (record.type === "childList") {
          for (const node of record.addedNodes) added.push(node.textContent ?? "");
          for (const node of record.removedNodes) other.push(`removed: ${node.textContent ?? ""}`);
        } else {
          other.push(`changed: ${record.target.textContent ?? ""}`);
        }
      }
    }).observe(document, { childList: true, subtree: true, characterData: true });
  }, region);
}

async function said(page: Page): Promise<{ added: string[]; other: string[] }> {
  return page.evaluate(() => {
    const live = (window as unknown as { __live: { added: string[]; other: string[] } }).__live;
    return { added: [...live.added], other: [...live.other] };
  });
}

test.describe("the live region", () => {
  test.use({ viewport: DESKTOP });

  test("is the page's only aria-live element, polite and empty at rest", async ({ page }) => {
    await page.goto("/");
    // Next.js adds its route announcer to <body> in an effect after hydration, so wait for its
    // shadow root before reading the page.
    await page.waitForFunction(
      () => document.querySelector("next-route-announcer")?.shadowRoot instanceof ShadowRoot,
    );
    // `querySelectorAll` does not enter shadow roots, so Next.js's own announcer is not counted.
    const live = await page.evaluate(() =>
      [...document.querySelectorAll("[aria-live]")].map((element) =>
        element.outerHTML.slice(0, 60),
      ),
    );
    expect(live).toHaveLength(1);
    const shadowHosts = await page.evaluate(() =>
      [...document.querySelectorAll("*")]
        .filter((element) => element.shadowRoot !== null)
        .map((element) => element.localName),
    );
    expect(shadowHosts).toEqual(["next-route-announcer"]);
    await expect(page.locator(region)).toHaveAttribute("aria-live", "polite");
    await expect(page.locator(`${region} p`)).toHaveCount(0);
  });

  test("hears a replay's start, each phase change once and its verdict, in order", async ({
    page,
  }) => {
    await recordRegion(page);
    await page.goto("/");
    await page.locator('[data-region="ask"] [data-chip-id="work"]').click();
    // Switching tabs while the run plays adds nothing to the region.
    await page.locator("#tab-trace").click();
    await page.locator("#tab-answer").click();
    await expect(page.locator(`${region} p`).last()).toHaveText(
      expectedAnnouncements.at(-1) ?? "",
      {
        timeout: 20_000,
      },
    );
    await page.locator("#tab-trace").click();
    await page.locator("#tab-answer").click();
    const { added, other } = await said(page);
    expect(added).toEqual(expectedAnnouncements);
    expect(other).toEqual([]);
    // Each phase's word is added exactly as often as the loop enters that phase, never more.
    for (const word of Object.values(words.loop)) {
      expect(added.filter((text) => text === word).length).toBe(
        expectedAnnouncements.filter((text) => text === word).length,
      );
    }
    // Nothing the answer channel streamed reaches the region.
    for (const event of events) {
      if (event.type === "text-delta") expect(added).not.toContain(event.text);
    }
  });

  test("says the ask box's live-off hint once each time the hint appears", async ({ page }) => {
    await recordRegion(page);
    // `?live=off` turns live prompts off in a test build.
    await page.goto("/?live=off");
    const input = page.locator('[data-region="ask"] input');
    await input.fill("What does Robin do on weekends?");
    await input.press("Enter");
    await expect(page.locator(`${region} p`)).toHaveText([config.ui.ask.liveOff]);
    await input.press("Enter");
    await input.press("Enter");
    expect((await said(page)).added).toEqual([config.ui.ask.liveOff]);
    // The box changes, the hint goes; a new question shows it, and it is said again, once.
    await input.fill("And on Mondays?");
    await input.press("Enter");
    expect((await said(page)).added).toEqual([config.ui.ask.liveOff, config.ui.ask.liveOff]);
    await expect(page.locator(`${region} p`)).toHaveCount(1);
  });
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false, viewport: DESKTOP });

  test("the Trace panel is complete at rest and the live region is there, empty", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.locator(`${pane} .empty`)).toHaveText(config.ui.trace.empty);
    await expect(page.locator(`${pane} .empty`)).toBeVisible();
    await expect(page.locator(`${pane} .tlist li`)).toHaveCount(0);
    await expect(page.locator(`${pane} pre.json`)).toBeHidden();
    await expect(page.locator(region)).toHaveAttribute("aria-live", "polite");
    await expect(page.locator(`${region} p`)).toHaveCount(0);
  });
});
