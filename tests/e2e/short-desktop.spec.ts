import { expect, type Page, test } from "./helpers/boot-seen";

// On desktop widths the board is one screen where its content fits. Below that height, 643 px, it
// grows to its content and the page scrolls. No card and no focused control may stay out of reach
// under the drawer's bar, which is fixed to the viewport's bottom.

const WIDTHS = [1024, 1280, 1440] as const;
const FITS = [900, 820, 700] as const;
const SHORT = [640, 600, 560, 500] as const;

const STATES = {
  idle: "/?state=idle",
  running: "/?state=running",
  answer: "/?state=answer",
  trace: "/?state=trace",
  refusal: "/?state=answer&fixture=gate-injection-run",
  contact: "/?state=answer&fixture=contact-run",
} as const;

const board = '[data-region="board"]';
const drawer = '[data-region="drawer"]';
const toggle = `${drawer} .dtog`;

// Every card of the three columns, the ask box, the gate, the agent card and the timeline.
const CARDS = `${board} > .ctx > *, ${board} > .mid > *, ${board} > .tools > *`;

async function open(page: Page, path: string, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto(path);
  // The state route plays its fixture to its pause, then applies the preset's drawer: every state
  // but idle leaves the board's idle status, and the toggle is hydrated.
  if (path !== STATES.idle) {
    await expect(page.locator(board)).not.toHaveAttribute("data-run", "idle", { timeout: 10_000 });
  }
  await page.waitForFunction(() => {
    const toggle = document.querySelector("[data-region='drawer'] .dtog");
    return toggle !== null && Object.keys(toggle).some((key) => key.startsWith("__reactProps"));
  });
  await page.waitForTimeout(300);
}

async function closeDrawer(page: Page): Promise<void> {
  if ((await page.locator(drawer).getAttribute("data-drawer")) === "open") {
    await page.locator(toggle).click();
    await expect(page.locator(drawer)).toHaveAttribute("data-drawer", "closed");
    // The drawer closes by its transform, over `drawer`: wait until only its bar shows.
    await expect
      .poll(() =>
        page.evaluate(() =>
          Math.round(
            window.innerHeight -
              (
                document.querySelector("[data-region='drawer']") as HTMLElement
              ).getBoundingClientRect().top,
          ),
        ),
      )
      .toBe(52);
  }
}

type Reach = {
  readonly scroll: number;
  readonly barTop: number;
  readonly viewport: number;
  readonly cut: readonly string[];
  readonly run: number;
};

// Scrolls the page to its end and reports every card whose bottom is under the drawer's bar.
function reach(page: Page): Promise<Reach> {
  return page.evaluate((cards) => {
    const root = document.scrollingElement as HTMLElement;
    window.scrollTo(0, root.scrollHeight);
    // The closed drawer is translated down to its bar, so its box's top is the bar's top.
    const barTop = (
      document.querySelector("[data-region='drawer']") as HTMLElement
    ).getBoundingClientRect().top;
    const cut: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(cards)) {
      const r = el.getBoundingClientRect();
      if (r.height === 0) continue;
      if (r.bottom > barTop + 0.5) {
        cut.push(el.dataset.context ?? el.dataset.tool ?? el.dataset.region ?? el.className);
      }
    }
    const run = document.querySelector(".mid > .run") as HTMLElement;
    return {
      scroll: root.scrollHeight - window.innerHeight,
      barTop,
      viewport: window.innerHeight,
      cut,
      run: run.getBoundingClientRect().height,
    };
  }, CARDS);
}

for (const width of WIDTHS) {
  for (const [state, path] of Object.entries(STATES)) {
    test(`${state} at ${width}: one screen where it fits, every card reachable where it does not`, async ({
      page,
    }) => {
      await open(page, path, width, FITS[0]);
      await closeDrawer(page);
      for (const height of [...FITS, ...SHORT]) {
        await page.setViewportSize({ width, height });
        const r = await reach(page);
        expect(r.cut, `${width} × ${height}: cards under the drawer's bar`).toEqual([]);
        // The closed drawer's bar is fixed at the viewport's bottom, whatever the page's scroll.
        expect(r.barTop, `${width} × ${height}: the bar`).toBeCloseTo(height - 52, 0);
        if ((FITS as readonly number[]).includes(height)) {
          expect(r.scroll, `${width} × ${height}: the page scrolls where the board fits`).toBe(0);
        } else {
          expect(r.scroll, `${width} × ${height}: the page does not scroll`).toBeGreaterThan(0);
          // The timeline keeps its floor and never collapses.
          expect(r.run, `${width} × ${height}: the timeline's height`).toBeGreaterThanOrEqual(132);
        }
      }
    });
  }
}

for (const width of WIDTHS) {
  test(`at ${width} × 500 Tab never leaves a focused control under the drawer's bar`, async ({
    page,
  }) => {
    await open(page, STATES.running, width, 500);
    await expect(page.locator(drawer)).toHaveAttribute("data-drawer", "closed");
    const count = await page.evaluate(
      () => document.querySelectorAll("a[href], button, input, [tabindex]").length,
    );
    let checked = 0;
    for (let press = 0; press < count + 2; press += 1) {
      await page.keyboard.press("Tab");
      const where = await page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        const bar = document.querySelector("[data-region='drawer']") as HTMLElement;
        if (active === null || active === document.body) return null;
        // The drawer's own bar and the top bar's controls are not on the board.
        if (active.closest("[data-region='drawer']") || active.closest(".top")) return null;
        const r = active.getBoundingClientRect();
        return {
          label: `${active.tagName} ${active.textContent?.trim().slice(0, 40) ?? ""}`,
          top: r.top,
          bottom: r.bottom,
          barTop: bar.getBoundingClientRect().top,
        };
      });
      if (where === null) continue;
      checked += 1;
      expect(
        where.bottom,
        `press ${press + 1}: "${where.label}" under the bar`,
      ).toBeLessThanOrEqual(where.barTop + 0.5);
      expect(
        where.top,
        `press ${press + 1}: "${where.label}" above the viewport`,
      ).toBeGreaterThanOrEqual(-0.5);
    }
    // The walk reached the board's controls: the ask box, its chips and the six tool cards at least.
    expect(checked).toBeGreaterThan(8);
  });
}

for (const width of WIDTHS) {
  test(`at ${width} × 500 the open drawer stays usable`, async ({ page }) => {
    await open(page, STATES.trace, width, 500);
    await expect(page.locator(drawer)).toHaveAttribute("data-drawer", "open");
    // Scrolled anywhere, the open drawer ends at the viewport's bottom and is at most the viewport
    // less the top bar, so its bar is in view. The preset opens it after the run, so its opening
    // transform may still be running: the box is read until it settles.
    for (const y of [0, 10_000]) {
      await page.evaluate((top) => window.scrollTo(0, top), y);
      const box = () =>
        page.evaluate(() => {
          const el = document.querySelector("[data-region='drawer']") as HTMLElement;
          const r = el.getBoundingClientRect();
          return { top: Math.round(r.top), bottom: Math.round(r.bottom) };
        });
      await expect.poll(async () => (await box()).bottom).toBe(500);
      expect((await box()).top).toBeGreaterThanOrEqual(56);
    }
    // Its body scrolls to its last line, which then sits inside the viewport.
    const last = await page.evaluate(() => {
      const body = document.querySelector("[data-region='drawer'] .drawer__b") as HTMLElement;
      body.scrollTop = body.scrollHeight;
      const panel = body.querySelector("[role='tabpanel']:not([hidden])") as HTMLElement;
      const r = panel.getBoundingClientRect();
      return { scrolls: body.scrollHeight > body.clientHeight, bottom: r.bottom };
    });
    expect(last.scrolls).toBe(true);
    expect(last.bottom).toBeLessThanOrEqual(500 + 0.5);
    // The tabs switch and the toggle closes it.
    await page.locator(`${drawer} [data-tab="answer"]`).click();
    await expect(page.locator(`${drawer} [data-tab="answer"]`)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.locator(toggle).click();
    await expect(page.locator(drawer)).toHaveAttribute("data-drawer", "closed");
  });
}
