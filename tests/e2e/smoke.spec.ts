import { expect, test } from "./helpers/boot-seen";

test("/ is served, prerendered, and loads the Geist fonts", async ({ page }) => {
  const response = await page.goto("/");
  expect(response?.status()).toBe(200);
  // A prerendered page is served from the build's cache; a dynamic one carries no cache header.
  expect(response?.headers()["x-nextjs-cache"]).toBe("HIT");

  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator("main[data-region='board']")).toHaveCount(1);

  const fonts = await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    return {
      sans: style.getPropertyValue("--font-geist-sans").trim(),
      mono: style.getPropertyValue("--font-geist-mono").trim(),
    };
  });
  expect(fonts.sans).toContain("GeistSans");
  expect(fonts.mono).toContain("GeistMono");
});
