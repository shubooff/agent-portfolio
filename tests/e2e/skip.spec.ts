import { expect, type Page, test } from "./helpers/boot-seen";
import config from "../sample-site/agent.config";

// A visitor who does not want to watch: the Skip button during a run. A key press
// while the answer still types is in live-presentation.spec.ts.

const board = 'main[data-region="board"]';
const drawer = '[data-region="drawer"]';
const line = `${drawer} #panel-answer .ans-line`;
const typed = `${line} [data-part="typed"]`;

async function open(page: Page): Promise<void> {
  await page.goto("/");
  await page.waitForFunction(() => {
    const input = document.querySelector('[data-region="ask"] input');
    return input !== null && Object.keys(input).some((key) => key.startsWith("__reactProps"));
  });
}

const skip = (page: Page) => page.getByRole("button", { name: config.ui.agent.skip, exact: true });
const start = (page: Page) => page.locator('[data-region="ask"] [data-chip-id="work"]').click();

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test.describe(`at ${viewport.width}`, () => {
    test.use({ viewport });

    test("Skip shows the whole answer at once and moves focus to it", async ({ page }) => {
      await open(page);
      await expect(skip(page)).toHaveCount(0);
      await start(page);
      await skip(page).focus();
      await page.keyboard.press("Enter");
      // Far below the run's own length of about ten seconds.
      await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 2_000 });
      await expect(page.locator(typed)).toHaveCount(0);
      await expect(page.locator(drawer)).toHaveAttribute("data-drawer", "open");
      await expect(page.getByRole("tab", { name: "Answer" })).toBeFocused();
      await expect(page.locator(line)).toBeInViewport();
      await expect(skip(page)).toHaveCount(0);

      // The next run plays at its own pace again.
      await page.locator(`${drawer} #panel-answer [data-chip-id]`).first().click();
      await expect(skip(page)).toHaveCount(1);
    });
  });
}

test("skipping an MCP call moves focus to the MCP tab", async ({ page }) => {
  await open(page);
  await page.getByRole("tab", { name: "MCP" }).click();
  await page.locator("#panel-mcp").getByRole("button", { name: config.ui.mcp.replay }).click();
  await skip(page).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 2_000 });
  const tab = page.getByRole("tab", { name: "MCP" });
  await expect(tab).toBeFocused();
  await expect(tab).toHaveAttribute("aria-selected", "true");
});

test("a run that ends under a focused Skip moves focus to the answer, and Esc keeps it", async ({
  page,
}) => {
  await open(page);
  await start(page);
  await skip(page).focus();
  await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 40_000 });
  const tab = page.getByRole("tab", { name: "Answer" });
  await expect(tab).toBeFocused();
  await page.locator(`${drawer} #panel-answer [data-chip-id]`).first().focus();
  await page.keyboard.press("Escape");
  await expect(page.locator(drawer)).toHaveAttribute("data-drawer", "closed");
  await expect(tab).toBeFocused();
});

test("skipping to a message leaves focus in its form", async ({ page }) => {
  await open(page);
  await page.locator('[data-region="ask"] [data-chip-id="contact"]').click();
  await skip(page).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(board)).toHaveAttribute("data-run", "awaiting-approval", {
    timeout: 2_000,
  });
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.closest("#panel-answer") !== null))
    .toBe(true);
});

test("reduced motion has nothing to skip", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  await start(page);
  await expect(page.locator(board)).toHaveAttribute("data-run", "running");
  await expect(skip(page)).toHaveCount(0);
});
