import { expect, type Page, test } from "./helpers/boot-seen";
import config from "../sample-site/agent.config";

// The page's layout at each width: what scrolls, the order of the regions, and the gate's container
// queries, which hide parts visually but keep every check in the accessibility tree.

type Box = { x: number; y: number; width: number; height: number };

async function box(page: Page, region: string): Promise<Box> {
  const found = await page.locator(`[data-region="${region}"]`).boundingBox();
  if (found === null) throw new Error(`${region} has no box`);
  return found;
}

for (const width of [360, 390, 767, 768, 820, 1023, 1024, 1440, 1920]) {
  test(`no sideways scroll and the badge is visible at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await expect(page.locator('[data-part="replay-badge"]')).toBeVisible();
  });
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1440, height: 800 },
  { width: 1024, height: 768 },
  { width: 820, height: 1180 },
  { width: 768, height: 1024 },
]) {
  test(`the board fits the viewport at ${viewport.width} x ${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    const scroll = await page.evaluate(
      () => document.documentElement.scrollHeight - document.documentElement.clientHeight,
    );
    expect(scroll).toBeLessThanOrEqual(0);
    // Nothing is laid under the closed drawer: every column ends above its bar.
    const drawer = await box(page, "drawer");
    for (const region of ["context", "timeline", "tools"]) {
      const area = await box(page, region);
      expect(area.y + area.height, region).toBeLessThanOrEqual(drawer.y + 1);
    }
  });
}

// A tablet shorter than the board's content scrolls the page, so every context card can be reached
// and the last one scrolls clear of the drawer's bar.
for (const viewport of [
  { width: 820, height: 700 },
  { width: 900, height: 700 },
]) {
  test(`every context card is reachable at ${viewport.width} x ${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    const last = page.locator("[data-context]").last();
    await last.scrollIntoViewIfNeeded();
    await page.mouse.wheel(0, 2000);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.documentElement.scrollHeight -
            document.documentElement.clientHeight -
            window.scrollY,
        ),
      )
      .toBeLessThanOrEqual(1);
    const card = await last.boundingBox();
    const drawer = await box(page, "drawer");
    if (card === null) throw new Error("the last context card has no box");
    expect(card.y).toBeGreaterThanOrEqual(0);
    expect(card.y + card.height).toBeLessThanOrEqual(drawer.y + 1);
    // The closed drawer keeps its measured open height and shows only its bar, which ends at the
    // bottom of the viewport.
    const bar = await page.locator('[data-region="drawer"] .drawer__h').boundingBox();
    const barEnd = (bar?.y ?? 0) + (bar?.height ?? 0);
    expect(barEnd).toBeGreaterThanOrEqual(viewport.height - 1);
    expect(barEnd).toBeLessThanOrEqual(viewport.height + 1);
    // The page scrolls, never the board.
    expect(
      await page.locator('[data-region="board"]').evaluate((element) => element.scrollTop),
    ).toBe(0);
  });
}

test("the page has one h1 and the board's column heads are headings", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.locator("h1")).toHaveText(config.identity.name);
  for (const [region, title] of [
    ["context", config.ui.context.title],
    ["tools", config.ui.tools.title],
    ["timeline", config.ui.timeline.title],
  ] as const) {
    await expect(
      page.locator(`[data-region="${region}"]`).getByRole("heading", { level: 2, name: title }),
      region,
    ).toBeVisible();
  }
});

test("at 1440 the columns are context, the middle, then tools", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const context = await box(page, "context");
  const ask = await box(page, "ask");
  const tools = await box(page, "tools");
  expect(context.x + context.width).toBeLessThanOrEqual(ask.x);
  expect(ask.x + ask.width).toBeLessThanOrEqual(tools.x);
});

test("at 820 the middle and context share a column beside the tools", async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.goto("/");
  const context = await box(page, "context");
  const timeline = await box(page, "timeline");
  const tools = await box(page, "tools");
  expect(timeline.y + timeline.height).toBeLessThanOrEqual(context.y);
  expect(context.x + context.width).toBeLessThanOrEqual(tools.x);
});

test("at 390 the regions stack in the phone's order", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const order = ["ask", "gate", "agent", "timeline", "tools", "context", "drawer"];
  const tops = [];
  for (const region of order) tops.push((await box(page, region)).y);
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  // The top bar wraps, and the badge sits on its second row.
  const brand = await page.locator('[data-region="top-bar"] .brand').boundingBox();
  const badge = await page.locator('[data-part="replay-badge"]').boundingBox();
  // The brand's box carries a padded tap target, so its middle marks the first row.
  expect(badge?.y ?? 0).toBeGreaterThan((brand?.y ?? 0) + (brand?.height ?? 0) / 2);
});

test("the gate's container queries hide parts and keep every check readable", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const gate = page.locator('[data-region="gate"]');
  const label = gate.locator("b");
  const checks = gate.locator("[data-check]");

  await gate.evaluate((element) => {
    (element as HTMLElement).style.width = "600px";
  });
  await expect(label).toBeVisible();
  await expect(checks.first()).toBeVisible();

  await gate.evaluate((element) => {
    (element as HTMLElement).style.width = "500px";
  });
  await expect(label).toBeHidden();
  await expect(checks.first()).toBeVisible();

  await gate.evaluate((element) => {
    (element as HTMLElement).style.width = "360px";
  });
  await expect(label).toBeVisible();
  // Under 380 px the checks are clipped, not removed: still four in the accessibility tree.
  await expect(gate.getByRole("listitem")).toHaveCount(4);
  const list = await gate.locator("ol").boundingBox();
  expect(list?.width ?? 0).toBeLessThanOrEqual(1);
});
