import { expect, test } from "@playwright/test";
import config from "../sample-site/agent.config";

// `/` answers a request whose `Accept` names `text/markdown` with the Markdown view, and anything
// else with the prerendered page.

const MARKDOWN = "text/markdown";
const BROWSER = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
const FIRST_LINE = `# ${config.identity.name}`;

function varyNames(value: string | undefined): string[] {
  return (value ?? "").split(",").map((name) => name.trim().toLowerCase());
}

test.describe("Markdown content negotiation on /", () => {
  // `Text/Markdown`: a media type is case-insensitive (RFC 9110).
  for (const accept of [
    MARKDOWN,
    `${MARKDOWN};q=0.1`,
    `text/html, ${MARKDOWN};q=0.5`,
    "Text/Markdown",
  ]) {
    test(`Accept: ${accept} gets the Markdown view, cacheable and varying on Accept`, async ({
      request,
    }) => {
      const response = await request.get("/", { headers: { Accept: accept } });
      expect(response.status()).toBe(200);
      const headers = response.headers();
      expect(headers["content-type"]).toBe("text/markdown; charset=utf-8");
      expect(varyNames(headers["vary"])).toContain("accept");
      expect(headers["cache-control"]).toBe("public, s-maxage=3600, stale-while-revalidate=86400");
      const body = await response.text();
      expect(body.split("\n")[0]).toBe(FIRST_LINE);
      expect(body).not.toContain("<html");
    });
  }

  for (const accept of [BROWSER, "*/*"]) {
    test(`Accept: ${accept} gets the prerendered page`, async ({ request }) => {
      const response = await request.get("/", { headers: { Accept: accept } });
      expect(response.status()).toBe(200);
      const headers = response.headers();
      expect(headers["content-type"]).toBe("text/html; charset=utf-8");
      // Served from the prerender, so negotiation costs the static page nothing.
      expect(headers["x-nextjs-prerender"]).toBeDefined();
      expect(await response.text()).toMatch(/^<!DOCTYPE html>/i);
      // Not asserted: `Vary: Accept` on the HTML. Next.js's page handler sets the HTML's `Vary`
      // itself.
    });
  }

  // A cache that revalidates its stored HTML for an agent sends the agent's `Accept` with the
  // HTML's validator. A 304 would let the cache hand out the page it holds.
  test("a Markdown request carrying the HTML's ETag gets the Markdown, not a 304", async ({
    request,
  }) => {
    const html = await request.get("/", { headers: { Accept: BROWSER } });
    const etag = html.headers()["etag"];
    expect(etag).toBeDefined();
    const page = await request.get("/", {
      headers: { Accept: BROWSER, "If-None-Match": etag ?? "" },
    });
    // The validator itself works: the same request for the page is answered 304.
    expect(page.status()).toBe(304);
    const markdown = await request.get("/", {
      headers: { Accept: MARKDOWN, "If-None-Match": etag ?? "" },
    });
    expect(markdown.status()).toBe(200);
    expect(markdown.headers()["content-type"]).toBe("text/markdown; charset=utf-8");
    expect((await markdown.text()).split("\n")[0]).toBe(FIRST_LINE);
  });

  test("a browser gets the board", async ({ page }) => {
    const response = await page.goto("/");
    expect(response?.headers()["content-type"]).toBe("text/html; charset=utf-8");
    await expect(page.locator('[data-region="board"]')).toHaveCount(1);
  });
});

test("/llms.txt is plain text from the registry, and not negotiated", async ({ request }) => {
  for (const accept of [MARKDOWN, BROWSER]) {
    const response = await request.get("/llms.txt", { headers: { Accept: accept } });
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toBe("text/plain; charset=utf-8");
    const body = await response.text();
    expect(body.split("\n")[0]).toBe(FIRST_LINE);
    expect(body).toContain(`> ${config.identity.summary}`);
    expect(body).toContain("## Machine access");
  }
});
