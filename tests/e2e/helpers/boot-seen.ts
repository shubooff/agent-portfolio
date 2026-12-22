import { test as base } from "@playwright/test";
import { BOOT_KEY } from "@/lib/boot";

// A first visit to `/` plays the boot, whose overlay covers the board. Suites that test the board
// open `/` as a visitor who has already seen it: the key is set before any page script runs.
// `boot.spec.ts` uses Playwright's own `test`.
export const test = base.extend({
  context: async ({ context }, use) => {
    await context.addInitScript((key: string) => {
      try {
        sessionStorage.setItem(key, "1");
      } catch {
        // A page whose storage is refused plays the boot; none of these suites opens one.
      }
    }, BOOT_KEY);
    await use(context);
  },
});

export { expect, type Locator, type Page } from "@playwright/test";
