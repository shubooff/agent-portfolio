import { expect, test } from "@playwright/test";
import { stubBotIdChallenge } from "./helpers/bot-challenge";

const drawer = '[data-region="drawer"]';

test("the skip link moves focus past the top bar", async ({ page }) => {
  await page.goto("/resume");
  await page.keyboard.press("Tab");
  await expect(page.locator(".skip-link")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("main")).toBeFocused();
});

test("an unknown address answers 404 with a way home", async ({ page }) => {
  const response = await page.goto("/nothing-here");
  expect(response?.status()).toBe(404);
  await page.getByRole("link", { name: "Go to the home page" }).click();
  await expect(page).toHaveURL("/");
});

test.describe("on a desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("an open tab is in the address and survives a reload", async ({ page }) => {
    await page.goto("/?tab=mcp");
    await expect(page.locator(drawer)).toHaveAttribute("data-drawer", "open");
    await expect(page.locator("#tab-mcp")).toHaveAttribute("aria-selected", "true");
    await page.locator("#tab-colophon").click();
    await expect(page).toHaveURL(/\?tab=colophon$/);
    await page.reload();
    await expect(page.locator("#tab-colophon")).toHaveAttribute("aria-selected", "true");
    await page.locator("#tab-colophon").press("Escape");
    await expect(page.locator(drawer)).toHaveAttribute("data-drawer", "closed");
    await expect(page).toHaveURL("/");
  });

  test("an address naming no tab opens nothing", async ({ page }) => {
    await page.goto("/?tab=nothing");
    await expect(page.locator(drawer)).toHaveAttribute("data-drawer", "closed");
  });

  test("keyboard focus on a card the drawer covers closes the drawer", async ({ page }) => {
    await page.goto("/?tab=mcp");
    await expect(page.locator(drawer)).toHaveAttribute("data-drawer", "open");
    const covered = page.locator('[data-region="tools"] button').last();
    const [card, sheet] = await Promise.all([
      covered.boundingBox(),
      page.locator(drawer).boundingBox(),
    ]);
    expect((card?.y ?? 0) + (card?.height ?? 0)).toBeGreaterThan(sheet?.y ?? 0);
    // From the drawer's first tab stop, Shift+Tab goes back to the last card on the board.
    await page.locator("#tab-mcp").focus();
    await page.keyboard.press("Shift+Tab");
    await expect(covered).toBeFocused();
    await expect(page.locator(drawer)).toHaveAttribute("data-drawer", "closed");
  });

  test("a live question shows that it is waiting for the server", async ({ page }) => {
    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await stubBotIdChallenge(page);
    await page.route("**/api/agent", async (route) => {
      await held;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "live-off" }),
      });
    });
    await page.goto("/?live=on");
    const form = page.locator('[data-region="ask"] form');
    await form.locator("input").fill("What has been built here?");
    await form.locator("button").click();
    await expect(form).toHaveAttribute("aria-busy", "true");
    await expect(form.locator("button")).toHaveText("Asking…");
    release();
    await expect(form).toHaveAttribute("aria-busy", "false");
    await expect(form.locator("button")).toHaveText("Ask");
  });
});
