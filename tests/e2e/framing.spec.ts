import { expect, test } from "@playwright/test";

// No site may frame a page of this one: the contact draft has a button that acts outside the page.

const HTML_PATHS = ["/", "/resume", "/?state=answer", "/e2e/states", "/no-such-page"];

test.describe("no framing", () => {
  for (const path of HTML_PATHS) {
    test(`${path} forbids every frame ancestor`, async ({ request }) => {
      const response = await request.get(path);
      const headers = response.headers();
      expect(headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
      expect(headers["x-frame-options"]).toBe("DENY");
      expect(headers["x-content-type-options"]).toBe("nosniff");
    });
  }

  // A route that sets `nosniff` itself keeps one value, not two (`headers()` and the route's own).
  for (const path of ["/llms.txt", "/api/mcp"]) {
    test(`${path} carries nosniff once`, async ({ request }) => {
      const response = await request.get(path);
      const values = response
        .headersArray()
        .filter((header) => header.name.toLowerCase() === "x-content-type-options");
      expect(values.map((header) => header.value)).toEqual(["nosniff"]);
    });
  }

  test("a page that frames the board gets an error page, not the board", async ({
    page,
    baseURL,
  }) => {
    const target = new URL("/", baseURL).href;
    // An answer is awaited before the check: the frame's navigation is refused, not pending.
    const answered = page.waitForResponse(target);
    await page.setContent(`<iframe src="${target}" width="800" height="400"></iframe>`);
    expect((await answered).status()).toBe(200);
    const frame = page.frames().find((candidate) => candidate !== page.mainFrame());
    await expect.poll(() => frame?.url()).toMatch(/^chrome-error:/);
    await expect(page.frameLocator("iframe").locator("main")).toHaveCount(0);
  });
});
