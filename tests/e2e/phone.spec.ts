import { expect, type Page, test } from "./helpers/boot-seen";
import config from "../sample-site/agent.config";

// What a phone shows without scrolling: who the page is about, and the answer once a run ends.

const board = 'main[data-region="board"]';
const heading = '[data-region="drawer"] #panel-answer .ans-t';
const drawer = '[data-region="drawer"]';
const panel = '[data-region="drawer"] #panel-answer';
const input = '[data-region="ask"] input';

test.use({ viewport: { width: 375, height: 667 } });
test.setTimeout(60_000);

async function open(page: Page): Promise<void> {
  await page.goto("/");
  await page.waitForFunction(() => {
    const field = document.querySelector('[data-region="ask"] input');
    return field !== null && Object.keys(field).some((key) => key.startsWith("__reactProps"));
  });
}

test("the first screen names the person and shows the whole hint", async ({ page }) => {
  await open(page);
  const who = page.locator('[data-region="top-bar"] .who');
  await expect(who).toBeInViewport({ ratio: 1 });
  await expect(who).toContainText(config.identity.name);
  await expect(page.locator(input)).toHaveAttribute("placeholder", config.ui.ask.placeholder);
  const hint = await page.locator(input).evaluate((element: HTMLInputElement) => {
    const style = getComputedStyle(element);
    const pen = document.createElement("canvas").getContext("2d");
    if (pen === null) throw new Error("no canvas");
    pen.font = `${style.fontSize} ${style.fontFamily}`;
    const room =
      element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return { text: pen.measureText(element.placeholder).width, room };
  });
  expect(hint.text).toBeLessThanOrEqual(hint.room);
});

test("the end of a run scrolls to the answer", async ({ page }) => {
  await open(page);
  await expect(page.locator(heading)).not.toBeInViewport();
  await page.locator('[data-region="ask"] [data-chip-id="work"]').click();
  await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 40_000 });
  await expect(page.locator(heading)).toBeInViewport({ ratio: 1 });
});

test("a typed suggested question plays its recording, and its answer comes into view", async ({
  page,
}) => {
  await open(page);
  const query = config.featuredQueries.find((candidate) => candidate.id === "work");
  await page.locator(input).fill(`${query?.prompt.toLowerCase().replace("?", "")} `);
  await page.locator(input).press("Enter");
  await expect(page.locator(input)).toHaveValue("");
  await expect(page.locator('[data-part="replay-badge"]')).toContainText(config.ui.top.badge);
  await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 40_000 });
  await expect(page.locator(heading)).toBeInViewport({ ratio: 1 });
  // The on-screen keyboard is put away with the field's focus.
  await expect(page.locator(input)).not.toBeFocused();
});

test("a visitor typing the next question is not moved", async ({ page }) => {
  await open(page);
  await page.locator('[data-region="ask"] [data-chip-id="work"]').click();
  await page.locator(input).fill("And the next one");
  await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 40_000 });
  await page.waitForTimeout(600);
  await expect(page.locator(input)).toBeFocused();
  await expect(page.locator(input)).toBeInViewport();
});

test("a visitor already reading the answer is not pulled back to its top", async ({ page }) => {
  await open(page);
  await page.locator('[data-region="ask"] [data-chip-id="work"]').click();
  await expect(page.locator(board)).toHaveAttribute("data-run", "running");
  const card = page.locator(`${panel} .card:not(.card--sk)`).first();
  await card.waitFor({ timeout: 40_000 });
  // Down into the answer, past the drawer's top.
  await card.evaluate((element) => element.scrollIntoView({ block: "start" }));
  await page.mouse.wheel(0, 10);
  await page.waitForTimeout(200);
  // Where the answer is on screen, not the page's scroll: the agent card above it gets shorter when
  // the run ends, and the browser scrolls by as much to hold the answer still.
  const top = async () => Math.round((await page.locator(drawer).boundingBox())?.y ?? NaN);
  const before = await top();
  expect(before).toBeGreaterThan(20);
  await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 40_000 });
  await page.waitForTimeout(800);
  expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(2);
});

test("the answer comes to the top when a shorter tab was selected", async ({ page }) => {
  await open(page);
  await page.getByRole("tab", { name: "MCP" }).click();
  await page.locator('[data-region="ask"] [data-chip-id="work"]').click();
  await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 40_000 });
  await expect
    .poll(async () => Math.round((await page.locator(drawer).boundingBox())?.y ?? -1), {
      timeout: 3_000,
    })
    .toBeLessThan(20);
});
