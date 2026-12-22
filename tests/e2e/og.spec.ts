import { expect, test } from "@playwright/test";

// The size is read from the PNG's own header, not from the metadata that names it.

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

test("the Open Graph image is a 1200 × 630 PNG", async ({ request }) => {
  const response = await request.get("/opengraph-image");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toBe("image/png");
  const body = await response.body();
  expect([...body.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
  // The IHDR chunk comes first: its width and height are big-endian at bytes 16 and 20.
  expect(body.subarray(12, 16).toString("ascii")).toBe("IHDR");
  expect(body.readUInt32BE(16)).toBe(1200);
  expect(body.readUInt32BE(20)).toBe(630);
  // Not a blank canvas: a drawn card compresses to more than a flat fill does.
  expect(body.length).toBeGreaterThan(10_000);
});

test("`/` names the image in its Open Graph and Twitter metadata", async ({ page }) => {
  await page.goto("/");
  for (const selector of ['meta[property="og:image"]', 'meta[name="twitter:image"]']) {
    await expect(page.locator(selector)).toHaveAttribute("content", /\/opengraph-image(\?|$)/);
  }
  await expect(page.locator('meta[property="og:image:width"]')).toHaveAttribute("content", "1200");
  await expect(page.locator('meta[property="og:image:height"]')).toHaveAttribute("content", "630");
});
