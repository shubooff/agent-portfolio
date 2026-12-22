import type { Page } from "@playwright/test";
import { BOOT_FAILSAFE } from "@/lib/boot";

// Keeps the head script from letting the page go by itself, so a slow machine still plays the boot.
export const withoutFailsafe = (page: Page) =>
  page.addInitScript((failsafe) => {
    const real = window.setTimeout.bind(window);
    window.setTimeout = ((handler: () => void, ms?: number, ...args: unknown[]) =>
      ms === failsafe ? 0 : real(handler, ms, ...args)) as typeof window.setTimeout;
  }, BOOT_FAILSAFE);
