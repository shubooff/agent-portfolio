import { expect, test } from "@playwright/test";

// The icons' sizes are read from the PNG files' own headers. Clients that read no icon link ask for
// `/favicon.ico`.

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

async function png(
  request: import("@playwright/test").APIRequestContext,
  url: string,
): Promise<{ width: number; height: number }> {
  const response = await request.get(url);
  expect(response.status(), url).toBe(200);
  expect(response.headers()["content-type"], url).toBe("image/png");
  const body = await response.body();
  expect([...body.subarray(0, 8)], url).toEqual(PNG_SIGNATURE);
  expect(body.subarray(12, 16).toString("ascii"), url).toBe("IHDR");
  return { width: body.readUInt32BE(16), height: body.readUInt32BE(20) };
}

for (const route of ["/", "/resume"] as const) {
  test(`${route} links the tab icon and the touch icon, and both answer as PNGs of their size`, async ({
    page,
    request,
  }) => {
    await page.goto(route);
    const icon = page.locator('link[rel="icon"]');
    await expect(icon).toHaveCount(1);
    await expect(icon).toHaveAttribute("type", "image/png");
    await expect(icon).toHaveAttribute("sizes", "32x32");
    const touch = page.locator('link[rel="apple-touch-icon"]');
    await expect(touch).toHaveCount(1);
    await expect(touch).toHaveAttribute("sizes", "180x180");

    const iconHref = await icon.getAttribute("href");
    const touchHref = await touch.getAttribute("href");
    expect(iconHref).not.toBeNull();
    expect(touchHref).not.toBeNull();
    expect(await png(request, iconHref ?? "")).toEqual({ width: 32, height: 32 });
    expect(await png(request, touchHref ?? "")).toEqual({ width: 180, height: 180 });
  });
}

test("/favicon.ico answers with the tab icon, not the 404 page", async ({ request }) => {
  expect(await png(request, "/favicon.ico")).toEqual({ width: 32, height: 32 });
  const [ico, icon] = await Promise.all([request.get("/favicon.ico"), request.get("/icon")]);
  expect(Buffer.compare(await ico.body(), await icon.body())).toBe(0);
});
