import type { Page } from "@playwright/test";

export const STUB_CHALLENGE = { b: 1, v: "e2e", e: "", d: 0 };

// BotID's client wraps `fetch` in a production build and first loads a challenge script that only
// Vercel's edge serves; without it the wrapped fetch rejects. This serves a stand-in in the
// protocol of botid 1.5.14 (`window.V_C.push`). The challenge arriving as the `x-is-human` header
// proves that the build registered the route.
export async function stubBotIdChallenge(page: Page): Promise<void> {
  await page.route(/\/a-4-a\/c\.js(\?|$)/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/javascript",
      body: `window.V_C.push(${JSON.stringify(STUB_CHALLENGE)});`,
    }),
  );
}
