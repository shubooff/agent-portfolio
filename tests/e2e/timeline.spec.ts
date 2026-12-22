import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "./helpers/boot-seen";
import { tokens } from "@/lib/motion/tokens";
import { displayTimes } from "@/lib/run/display";
import { type AgentEvent, type Trace, TraceSchema } from "@/lib/schema";

// The run timeline. Bars are placed on display time (`displayTimes()`), and the times in their
// names and words are the measured ones. Expected values are computed here from the fixture file,
// never from lanes().

function trace(name: string): Trace {
  return TraceSchema.parse(JSON.parse(readFileSync(`tests/fixtures/${name}.json`, "utf8")));
}

const FIT = trace("fit-run");
const MCP = trace("mcp-run");
const TOOL_ERROR = trace("tool-error-run");

function seconds(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

// The axis on display time: while live max(1500, now × 1.12), once done max(1000, total), the total
// moved as far as the last event was.
function axisOf(events: readonly AgentEvent[], count: number): number {
  const played = events.slice(0, count);
  const times = displayTimes(played);
  const nowMs = times.at(-1) ?? 0;
  const last = played.at(-1);
  if (last?.type === "run-finish") return Math.max(1000, last.totalMs + (nowMs - last.atMs));
  return Math.max(1500, nowMs * 1.12);
}

type Bar = {
  readonly name: string;
  // Measured, the events' atMs: what the bar's name and words say.
  readonly startMs: number;
  readonly endMs: number;
  // The measured duration written in the name, or "open".
  readonly measured: string;
  // Display time: where the bar is drawn.
  readonly fromMs: number;
  readonly toMs: number;
  readonly open: boolean;
};

// One bar per tool call in the first `count` events, numbered in call order, ended by its result.
function toolBars(events: readonly AgentEvent[], count: number): readonly Bar[] {
  const played = events.slice(0, count);
  const times = displayTimes(played);
  const nowAt = played.at(-1)?.atMs ?? 0;
  const nowShown = times.at(-1) ?? 0;
  return played.flatMap((event, index): Bar[] => {
    if (event.type !== "tool-call") return [];
    const number = played.slice(0, index + 1).filter((e) => e.type === "tool-call").length;
    const endIndex = played.findIndex(
      (e) => (e.type === "tool-result" || e.type === "tool-error") && e.callId === event.callId,
    );
    const end = played[endIndex];
    const name = `#${number} ${event.tool}`;
    const fromMs = times[index] ?? 0;
    if (end === undefined) {
      return [
        {
          name,
          startMs: event.atMs,
          endMs: nowAt,
          measured: "open",
          fromMs,
          toMs: nowShown,
          open: true,
        },
      ];
    }
    const measured = `${seconds(end.atMs - event.atMs)}${end.type === "tool-error" ? " · error" : ""}`;
    return [
      {
        name,
        startMs: event.atMs,
        endMs: end.atMs,
        measured,
        fromMs,
        toMs: times[endIndex] ?? 0,
        open: false,
      },
    ];
  });
}

// A span of the run between two events of these types (the first of each), closed.
function spanBar(
  events: readonly AgentEvent[],
  name: string,
  from: AgentEvent["type"],
  to: AgentEvent["type"],
): Bar {
  const times = displayTimes(events);
  const a = events.findIndex((event) => event.type === from);
  const b = events.findIndex((event) => event.type === to);
  const startMs = events[a]?.atMs ?? -1;
  const endMs = events[b]?.atMs ?? -1;
  return {
    name,
    startMs,
    endMs,
    measured: seconds(endMs - startMs),
    fromMs: times[a] ?? -1,
    toMs: times[b] ?? -1,
    open: false,
  };
}

function segment(page: Page, name: string): Locator {
  return page.locator(`[data-region="timeline"] .seg[aria-label^="${name} · "]`);
}

// The narrowest bar (6 px of padding a side), and the sizes that decide which words fit a bar.
const MIN_PX = 12;
const GLYPH_PX = 6.3;
const PADDING_PX = 12;

/** Waits until no transition runs in the timeline: once a run ends its axis settles over one. */
async function settled(page: Page): Promise<void> {
  await timeline(page).evaluate(async (root) => {
    for (;;) {
      const running = root.getAnimations({ subtree: true });
      if (running.length === 0) return;
      await Promise.all(running.map((a) => a.finished.catch(() => undefined)));
    }
  });
}

// The bar's name, its box on the display axis (`axisMs`) and the words it shows.
async function expectBar(page: Page, bar: Bar, axisMs: number): Promise<void> {
  const element = segment(page, bar.name);
  await expect(element).toHaveCount(1);
  await expect(element).toHaveAttribute(
    "aria-label",
    `${bar.name} · ${bar.measured} (t ${bar.startMs}–${bar.endMs} ms)`,
  );
  await settled(page);
  const placed = await element.evaluate((node) => {
    const track = node.parentElement?.getBoundingClientRect();
    const box = node.getBoundingClientRect();
    const shown = [...node.querySelectorAll(".seg__t")]
      .filter((text) => text.getBoundingClientRect().width > 0)
      .map((text) => text.textContent ?? "");
    return track === undefined
      ? null
      : { left: box.left - track.left, width: box.width, track: track.width, shown };
  });
  expect(placed).not.toBeNull();
  if (placed === null) return;
  const left = (bar.fromMs / axisMs) * placed.track;
  const width = ((bar.toMs - bar.fromMs) / axisMs) * placed.track;
  expect(placed.left).toBeCloseTo(left, 0);
  expect(placed.width).toBeCloseTo(Math.max(width, MIN_PX), 0);
  // The first of its words that fits, by the bar's drawn width; a closed bar's first has its
  // measured time, an open bar has none.
  const label = bar.name;
  const texts = [
    ...(bar.open ? [] : [`${label} · ${bar.measured.replace(" · error", "")}`]),
    label,
    ...(label.includes(" ") ? [label.split(" ")[0] ?? ""] : []),
  ];
  const fits = texts.find((text) => placed.width >= text.length * GLYPH_PX + PADDING_PX + 0.5);
  const tight = texts.some(
    (text) => Math.abs(placed.width - (text.length * GLYPH_PX + PADDING_PX)) <= 0.5,
  );
  if (!tight) expect(placed.shown, bar.name).toEqual(fits === undefined ? [] : [fits]);
  else expect(placed.shown.length, bar.name).toBeLessThanOrEqual(1);
}

// The rows: the gate, the context, the agent's one row, the tool rows (only the first named), then
// the events row.
async function expectLanes(page: Page, tools: number, labelled = true): Promise<void> {
  const rows = await timeline(page)
    .locator(".run__row")
    .evaluateAll((nodes) =>
      nodes.map((node) => [
        node.getAttribute("data-lane") ?? "",
        node.querySelector(".run__l")?.textContent ?? "",
      ]),
    );
  const toolRows = Array.from({ length: tools }, (_, index) => [
    `tools-${index + 1}`,
    index === 0 ? "tools" : "",
  ]);
  expect(rows).toEqual([
    ...(labelled
      ? [
          ["gate", "gate"],
          ["context", "context"],
          ["agent", "agent"],
        ]
      : []),
    ...toolRows,
    ["events", "events"],
  ]);
}

async function ticks(page: Page): Promise<readonly string[]> {
  return page
    .locator('[data-region="timeline"] [data-lane="events"] .tick')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("title") ?? ""));
}

const timeline = (page: Page): Locator => page.locator('[data-region="timeline"]');
const meta = (page: Page): Locator =>
  page.locator('[data-region="timeline"] [data-part="run-meta"]');
const lanesFigure = (page: Page): Locator => page.locator('[data-region="timeline"] .run__lanes');

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test.describe(`the run timeline (${reducedMotion} motion)`, () => {
    test.use({ viewport: { width: 1440, height: 900 } });
    test.beforeEach(async ({ page }) => {
      await page.emulateMedia({ reducedMotion });
    });

    test("at rest: the idle meta and the empty sentence, no axis", async ({ page }) => {
      await page.goto("/");
      await expect(meta(page)).toHaveText("no run yet");
      await expect(timeline(page).locator(".run__empty")).toBeVisible();
      await expect(timeline(page).locator(".seg")).toHaveCount(0);
      await expect(lanesFigure(page)).not.toHaveAttribute("data-open");
      // No axis with times: bars are on display time, and the run's measured time is in the meta
      // line.
      await expect(timeline(page).locator(".run__axis")).toHaveCount(0);
    });

    test("while a run plays: live, the open bars drawn to the last event", async ({ page }) => {
      await page.goto("/?state=running");
      // fit-run paused after index 7, its third tool-call at 2420 ms: the meta is measured time.
      await expect(meta(page)).toHaveText("running · 2.4 s");
      await expect(lanesFigure(page)).toHaveAttribute("data-open", "");
      await expect(timeline(page).locator(".run__axis")).toHaveCount(0);
      await expect(timeline(page).locator(".run__grid")).toHaveCount(3);
      const axisMs = axisOf(FIT.events, 8);
      const bars = toolBars(FIT.events, 8);
      expect(bars.map((bar) => bar.measured)).toEqual(["open", "open", "open"]);
      for (const bar of bars) {
        await expectBar(page, bar, axisMs);
        await expect(segment(page, bar.name)).toHaveAttribute("data-open", "");
      }
      await expectLanes(page, 3);
      // The plan runs from context-ready: the model's time to its first stream part is in it.
      await expectBar(page, spanBar(FIT.events, "plan", "context-ready", "tool-call"), axisMs);
      // The context took 340 ms and is drawn as at least 520 ms of display time; its name says 340.
      const context = spanBar(FIT.events, "context", "gate-result", "context-ready");
      expect(context.toMs - context.fromMs).toBeGreaterThanOrEqual(520);
      await expectBar(page, context, axisMs);
    });

    test("after the run: final, every bar from its events, on display time", async ({ page }) => {
      await page.goto("/?state=answer");
      const finish = FIT.events.at(-1);
      expect(finish?.type).toBe("run-finish");
      const totalMs = finish?.type === "run-finish" ? finish.totalMs : 0;
      await expect(meta(page)).toHaveText(`4 calls · ${seconds(totalMs)}`);
      await expect(lanesFigure(page)).not.toHaveAttribute("data-open");
      await expect(timeline(page).locator("[data-open]")).toHaveCount(0);
      const axisMs = axisOf(FIT.events, FIT.events.length);
      for (const bar of toolBars(FIT.events, FIT.events.length)) await expectBar(page, bar, axisMs);
      await expectBar(page, spanBar(FIT.events, "pass", "run-start", "gate-result"), axisMs);
      await expectBar(page, spanBar(FIT.events, "context", "gate-result", "context-ready"), axisMs);
      await expectLanes(page, 3);
    });

    test("mid-run pauses: each drawn bar is the recorded one at that moment", async ({ page }) => {
      for (const pause of [5, 9, 14, 15, 24]) {
        await page.goto(`/?state=running&pause=${pause}`);
        const played = FIT.events.slice(0, pause + 1);
        const nowMs = played.at(-1)?.atMs ?? 0;
        const done = played.at(-1)?.type === "run-finish";
        await expect(meta(page)).toHaveText(
          done ? `4 calls · ${seconds(nowMs)}` : `running · ${seconds(nowMs)}`,
        );
        const axisMs = axisOf(FIT.events, pause + 1);
        for (const bar of toolBars(FIT.events, pause + 1)) await expectBar(page, bar, axisMs);
        if (done) await expect(lanesFigure(page)).not.toHaveAttribute("data-open");
        else await expect(lanesFigure(page)).toHaveAttribute("data-open", "");
      }
    });

    test("an MCP run: one bar, no gate or context row", async ({ page }) => {
      await page.goto("/?state=mcp");
      await expect(meta(page)).toHaveText("1 call · 46 ms");
      await expectLanes(page, 1, false);
      // Its 41 ms call is drawn as long as the stage plays it, at least 520 ms of display time.
      for (const bar of toolBars(MCP.events, MCP.events.length)) {
        expect(bar.toMs - bar.fromMs).toBeGreaterThanOrEqual(520);
        await expectBar(page, bar, axisOf(MCP.events, MCP.events.length));
      }
    });

    test("a tool error ends its bar at the error and marks it", async ({ page }) => {
      await page.goto("/?state=answer&fixture=tool-error-run");
      await expect(lanesFigure(page)).not.toHaveAttribute("data-open");
      const bars = toolBars(TOOL_ERROR.events, TOOL_ERROR.events.length);
      const errored = bars.filter((bar) => bar.measured.endsWith("error"));
      expect(errored).toHaveLength(1);
      const axisMs = axisOf(TOOL_ERROR.events, TOOL_ERROR.events.length);
      for (const bar of bars) await expectBar(page, bar, axisMs);
      await expect(timeline(page).locator(".seg[data-error]")).toHaveCount(1);
      await expect(timeline(page).locator(".seg[data-error]")).toHaveAttribute(
        "aria-label",
        new RegExp(`^${errored[0]?.name ?? "none"} · `),
      );
    });
  });
}

test("reduced motion: the timeline runs no animation and no transition, and draws the same", async ({
  browser,
}) => {
  const draw = async (reducedMotion: "reduce" | "no-preference") => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      reducedMotion,
    });
    const page = await context.newPage();
    await page.goto("/?state=running&pause=15");
    await expect(meta(page)).toHaveText(/^running · /);
    const drawn = await timeline(page)
      .locator(".seg, .tick, .run__now")
      .evaluateAll((nodes) =>
        nodes.map((node) => {
          const el = node as HTMLElement;
          const box = el.getBoundingClientRect();
          return [el.getAttribute("aria-label") ?? el.title, el.style.cssText, box.x, box.width];
        }),
      );
    const motion = await timeline(page).evaluate((root) => ({
      animations: root.getAnimations({ subtree: true }).length,
      transitions: [...root.querySelectorAll(".seg, .run__lanes")].map(
        (node) => getComputedStyle(node).transitionDuration,
      ),
    }));
    await context.close();
    return { drawn, motion };
  };
  const reduced = await draw("reduce");
  const full = await draw("no-preference");
  expect(reduced.drawn).toEqual(full.drawn);
  expect(reduced.motion.animations).toBe(0);
  expect(new Set(reduced.motion.transitions)).toEqual(new Set(["0s"]));
});

// When the run ends, the live axis (the shown time × 1.12) fits the run's total in one eased
// transition of the lanes' `--axis`, and every bar and tick rescales with it. While the run is live
// nothing on the track moves by a transition: each frame is the stage clock's time.
test("the axis eases to the run's total once it ends, and nothing moves by a transition while it is live", async ({
  browser,
}) => {
  const transitions = async (
    reducedMotion: "reduce" | "no-preference",
    state: "running" | "answer",
  ): Promise<readonly string[]> => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      reducedMotion,
    });
    const page = await context.newPage();
    await page.goto(`/?state=${state}`);
    await expect(meta(page)).toHaveText(state === "running" ? /^running · / : / calls · /);
    const found = await timeline(page)
      .locator(".run__lanes, .seg, .tick")
      .evaluateAll((nodes) =>
        nodes.map((node) => {
          const style = getComputedStyle(node);
          return `${node.className.split(" ")[0]}: ${style.transitionProperty} / ${style.transitionDuration} / ${style.transitionTimingFunction}`;
        }),
      );
    await context.close();
    return [...new Set(found)];
  };
  const ms = `${tokens.duration.status / 1000}s`;
  const ease = tokens.easing.standard;
  const seg = `seg: background-color, color / ${ms}, ${ms} / ${ease}, ${ease}`;
  expect(await transitions("no-preference", "running")).toEqual([
    "run__lanes: all / 0s / ease",
    seg,
    "tick: all / 0s / ease",
  ]);
  expect(await transitions("no-preference", "answer")).toEqual([
    `run__lanes: --axis / ${ms} / ${ease}`,
    seg,
    "tick: all / 0s / ease",
  ]);
  // globals.css: `transition: none` under reduced motion, so nothing settles over time.
  expect(await transitions("reduce", "answer")).toEqual([
    "run__lanes: none / 0s / ease",
    "seg: none / 0s / ease",
    "tick: none / 0s / ease",
  ]);
});

test("/e2e/states draws the timeline live, done, with a tool error, after a run-error and over MCP", async ({
  page,
}) => {
  await page.goto("/e2e/states");
  const sheet = (name: string): Locator =>
    page.locator(`[data-state="${name}"] [data-region="timeline"]`);
  await expect(sheet("live").locator('[data-part="run-meta"]')).toHaveText("running · 2.4 s");
  await expect(sheet("live").locator(".run__lanes")).toHaveAttribute("data-open", "");
  await expect(sheet("done").locator('[data-part="run-meta"]')).toHaveText("4 calls · 6.1 s");
  await expect(sheet("done").locator("[data-open]")).toHaveCount(0);
  await expect(sheet("tool error").locator(".seg[data-error]")).toHaveCount(1);
  await expect(sheet("mcp").locator('[data-part="run-meta"]')).toHaveText("1 call · 46 ms");
});

// The answer channel's events are ticked alongside the run's own, each titled with its recorded
// atMs.
test("the events row ticks the answer channel's text-delta and block events", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?state=answer");
  const answer = FIT.events.filter(
    (event) => event.type === "text-delta" || event.type === "block",
  );
  expect(answer.length).toBeGreaterThan(0);
  await expect(meta(page)).toHaveText(/ calls · /);
  const titles = await ticks(page);
  expect(titles).toHaveLength(FIT.events.length);
  for (const event of answer) expect(titles).toContain(`${event.atMs} ms · ${event.type}`);
  await expect(timeline(page).locator('[data-lane="events"] .tick[title$="· block"]')).toHaveCount(
    FIT.events.filter((event) => event.type === "block").length,
  );

  // Mid-run the row holds the answer events played so far and no others.
  await page.goto("/?state=running&pause=14");
  await expect(meta(page)).toHaveText(/^running · /);
  expect(await ticks(page)).toEqual(
    FIT.events.slice(0, 15).map((event) => `${event.atMs} ms · ${event.type}`),
  );
});

// The lanes scroll down inside their card when the run has more rows than fit, as on a short
// desktop. There they are a tab stop and the arrow keys scroll them; where they fit they take no
// focus. Chromium lets Tab reach any scroller on its own, so the tests also check the `tabindex`
// the page sets and axe's `scrollable-region-focusable`, which other browsers need.

const ask = '[data-region="ask"]';
const firstTool = '[data-region="tools"] [data-tool]';

// Tabs from the ask box until focus leaves it.
async function tabPastAsk(page: Page): Promise<void> {
  await page.locator(`${ask} input`).focus();
  for (let i = 0; i < 30; i += 1) {
    await page.keyboard.press("Tab");
    const inAsk = await page.evaluate(
      (selector) => document.activeElement?.closest(selector) !== null,
      ask,
    );
    if (!inAsk) return;
  }
  throw new Error("Tab never left the ask box");
}

// Chromium animates a keyboard scroll and folds a key pressed during it into the same scroll, so
// the test waits for the scroll's `scrollend` before the next key. It only counts `scrollend`
// events, because on Linux their order against `scroll` events and `scrollTop` is not reliable.
type ScrollEnds = { lanesScrollEnds: number };

async function countScrollEnds(lanes: Locator): Promise<void> {
  await lanes.evaluate((el) => {
    const count = window as unknown as ScrollEnds;
    count.lanesScrollEnds = 0;
    el.addEventListener("scrollend", () => {
      count.lanesScrollEnds += 1;
    });
  });
}

// Presses `key` on the focused lanes and waits for `reached`, then for one more `scrollend` if the
// key moved them. A key that cannot move them starts no scroll, so it is not waited for.
async function pressAndSettle(
  page: Page,
  lanes: Locator,
  key: string,
  reached: () => Promise<void>,
): Promise<void> {
  const before = await lanes.evaluate((el) => ({
    top: el.scrollTop,
    ends: (window as unknown as ScrollEnds).lanesScrollEnds,
  }));
  await page.keyboard.press(key);
  await reached();
  if ((await lanes.evaluate((el) => el.scrollTop)) === before.top) return;
  await expect
    .poll(
      () => page.evaluate(() => (window as unknown as ScrollEnds).lanesScrollEnds),
      `the scroll ${key} started has ended`,
    )
    .toBeGreaterThan(before.ends);
}

function hexToRgb(hex: string): string {
  const value = hex.trim().replace("#", "");
  const [r, g, b] = [0, 2, 4].map((at) => Number.parseInt(value.slice(at, at + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
}

const SHORT_DESKTOP = { width: 1280, height: 640 };

for (const viewport of [SHORT_DESKTOP]) {
  for (const state of ["running", "answer", "trace"] as const) {
    test(`at ${viewport.width}×${viewport.height}, ${state}: Tab reaches the scrolling lanes, ringed, and the arrows scroll them`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto(`/?state=${state}`);
      const lanes = lanesFigure(page);
      await expect(lanes).toHaveAttribute("tabindex", "0");
      expect(
        await lanes.evaluate((el) => el.scrollHeight - el.clientHeight),
        "the lanes scroll down here",
      ).toBeGreaterThan(1);

      await tabPastAsk(page);
      await expect(lanes).toBeFocused();
      const ring = await lanes.evaluate((el) => {
        const style = getComputedStyle(el);
        return {
          visible: el.matches(":focus-visible"),
          style: style.outlineStyle,
          width: style.outlineWidth,
          offset: style.outlineOffset,
          color: style.outlineColor,
          token: getComputedStyle(document.documentElement).getPropertyValue("--color-focus-ring"),
        };
      });
      expect(ring).toMatchObject({ visible: true, style: "solid", width: "2px", offset: "2px" });
      expect(ring.color).toBe(hexToRgb(ring.token));

      expect(await lanes.evaluate((el) => el.scrollTop)).toBe(0);
      await countScrollEnds(lanes);
      const fromBottom = (): Promise<number> =>
        lanes.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
      await pressAndSettle(page, lanes, "ArrowDown", async () => {
        await expect.poll(() => lanes.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      });
      await pressAndSettle(page, lanes, "End", async () => {
        await expect.poll(fromBottom).toBeLessThanOrEqual(1);
      });
      await pressAndSettle(page, lanes, "ArrowUp", async () => {
        await expect.poll(fromBottom).toBeGreaterThan(1);
      });
      await pressAndSettle(page, lanes, "Home", async () => {
        await expect.poll(() => lanes.evaluate((el) => el.scrollTop)).toBe(0);
      });

      // The next stop is the first tool card: the lanes sit between the ask box and the tools.
      await page.keyboard.press("Tab");
      await expect(page.locator(firstTool).first()).toBeFocused();

      const axe = await new AxeBuilder({ page })
        .include('[data-region="timeline"]')
        .withRules(["scrollable-region-focusable"])
        .analyze();
      expect(axe.violations).toEqual([]);
    });
  }
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 820, height: 1180 },
  { width: 390, height: 844 },
]) {
  test(`at ${viewport.width} the boards' runs fit and take no focus: Tab goes from the ask box to the tool cards`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    for (const state of ["running", "answer", "trace"] as const) {
      await page.goto(`/?state=${state}`);
      await expect(meta(page)).toHaveText(state === "running" ? /^running · / : / calls · /);
      const lanes = lanesFigure(page);
      expect(await lanes.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(
        1,
      );
      await expect(lanes).not.toHaveAttribute("tabindex");
    }
    await tabPastAsk(page);
    await expect(page.locator(firstTool).first()).toBeFocused();
  });
}

test("the lanes' tab stop follows a resize: on at a short desktop, off again at 1440", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?state=answer");
  const lanes = lanesFigure(page);
  await expect(meta(page)).toHaveText(/ calls · /);
  await expect(lanes).not.toHaveAttribute("tabindex");
  await page.setViewportSize(SHORT_DESKTOP);
  await expect(lanes).toHaveAttribute("tabindex", "0");
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(lanes).not.toHaveAttribute("tabindex");
});

test("the lanes' tab stop follows the run: none at rest, one once the rows outgrow the card", async ({
  page,
}) => {
  await page.setViewportSize(SHORT_DESKTOP);
  await page.goto("/");
  const lanes = lanesFigure(page);
  await expect(meta(page)).toHaveText("no run yet");
  await expect(lanes).not.toHaveAttribute("tabindex");
  // A suggestion chip plays a run whose rows outgrow the short desktop's 132 px card.
  await page.locator(`${ask} [data-chip-id]`).first().click();
  await expect(page.locator('main[data-region="board"]')).toHaveAttribute("data-run", "finished", {
    timeout: 30_000,
  });
  await expect(lanes).toHaveAttribute("tabindex", "0");
});

test("the server's lanes are no tab stop: without JavaScript nothing scrolls and nothing is focusable", async ({
  request,
}) => {
  const html = await (await request.get("/")).text();
  const figure = /<figure[^>]*class="run__lanes"[^>]*>/.exec(html)?.[0];
  expect(figure).toBeDefined();
  expect(figure).not.toContain("tabindex");
});

// With no run the lanes hold the empty sentence and never scroll, so they carry no tab stop. Short
// desktops tighten the rows to 16 px, the tightest case.
for (const viewport of [
  { width: 1280, height: 640 },
  { width: 1366, height: 650 },
  { width: 1024, height: 640 },
  { width: 1440, height: 900 },
  { width: 820, height: 1180 },
  { width: 390, height: 844 },
]) {
  test(`at ${viewport.width}×${viewport.height}, before a run, the lanes neither overflow nor take focus`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await expect(meta(page)).toHaveText("no run yet");
    // After the timeline island has hydrated and measured its box.
    await page.waitForFunction(() => {
      const figure = document.querySelector('[data-region="timeline"] .run__lanes');
      return figure !== null && Object.keys(figure).some((key) => key.startsWith("__reactProps"));
    });
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(null))));
    const lanes = lanesFigure(page);
    await expect(lanes).not.toHaveAttribute("tabindex");
    expect(await lanes.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
  });
}

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  for (const viewport of [
    { width: 1280, height: 640 },
    { width: 1366, height: 650 },
  ]) {
    test(`at ${viewport.width}×${viewport.height} the empty lanes do not overflow`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto("/");
      const lanes = lanesFigure(page);
      await expect(lanes).not.toHaveAttribute("tabindex");
      expect(await lanes.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(
        0,
      );
    });
  }
});

// Lanes that stop scrolling while they hold focus keep their tab stop, so focus never drops to the
// body; they give it up when focus leaves.
test("the focused lanes keep focus when a resize stops them scrolling, and lose the stop on blur", async ({
  page,
}) => {
  await page.setViewportSize(SHORT_DESKTOP);
  await page.goto("/?state=answer");
  const lanes = lanesFigure(page);
  await expect(lanes).toHaveAttribute("tabindex", "0");
  await tabPastAsk(page);
  await expect(lanes).toBeFocused();

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect
    .poll(() => lanes.evaluate((el) => el.scrollHeight - el.clientHeight))
    .toBeLessThanOrEqual(1);
  // Give the observer a frame to measure, then focus is still on the lanes.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(null))));
  await expect(lanes).toBeFocused();
  await expect(lanes).toHaveAttribute("tabindex", "0");

  // Tab away: the stop goes, and Shift+Tab back from the first tool card skips the lanes.
  await page.keyboard.press("Tab");
  await expect(page.locator(firstTool).first()).toBeFocused();
  await expect(lanes).not.toHaveAttribute("tabindex");
  await page.keyboard.press("Shift+Tab");
  await expect(lanes).not.toBeFocused();
  expect(
    await page.evaluate((selector) => document.activeElement?.closest(selector) !== null, ask),
  ).toBe(true);
});
