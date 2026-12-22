import { expect, test } from "./helpers/boot-seen";
import { siteVersion } from "@/lib/release";
import config from "../sample-site/agent.config";

// The config's `repository` decides the version, the GitHub button and every link to the
// repository. This checks the state the config holds; tests/unit/private-repository.test.ts renders
// both.

const { url, visibility } = config.repository;
const ADDRESS = url.replace(/^https:\/\//, "");

for (const width of [1440, 820, 390]) {
  test(`the top bar follows the repository's visibility (${visibility}) at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    const bar = page.locator('[data-region="top-bar"]');
    const version = bar.locator('[data-part="version"]');
    const button = bar.locator("a.src");
    if (visibility === "private") {
      await expect(version).toHaveCount(0);
      await expect(button).toHaveCount(0);
      // The bar keeps its height: on a phone the brand's margin box holds the first row the version set.
      const height = await bar.evaluate((el) => el.getBoundingClientRect().height);
      expect(height).toBe(width === 1440 ? 56 : width === 820 ? 52 : 65);
    } else {
      await expect(version).toHaveText(siteVersion);
      await expect(button).toHaveAttribute("href", url);
      await expect(bar.getByRole("link", { name: config.ui.top.sourceLabel })).toHaveCount(1);
    }
    await expect(bar.locator('[data-part="resume"]')).toBeVisible();
    await expect(bar.locator('[data-part="replay-badge"]')).toBeVisible();
    if (visibility === "private") {
      await expect(page.locator(`a[href*="${ADDRESS}"]`)).toHaveCount(0);
    }
  });
}

test("no page or machine text names the repository while it is private", async ({ request }) => {
  test.skip(visibility === "public", "the repository is public: it is linked");
  for (const [path, headers] of [
    ["/", {}],
    ["/", { accept: "text/markdown" }],
    ["/resume", {}],
    ["/llms.txt", {}],
  ] as const) {
    const response = await request.get(path, { headers });
    expect(response.status(), path).toBe(200);
    const body = await response.text();
    expect(body, path).not.toContain(ADDRESS);
    expect(body, path).not.toContain('data-part="version"');
    expect(body, path).not.toContain(config.ui.top.sourceLabel);
  }
});
