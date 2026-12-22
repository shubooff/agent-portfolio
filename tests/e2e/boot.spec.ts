import { expect, type Page, test } from "@playwright/test";
import { ASSEMBLY_ELEMENTS, BOOT_MARK, BOOT_FRAME, BOOT_KEY, assemblyMs, lineAt } from "@/lib/boot";
import { tokens } from "@/lib/motion/tokens";
import { siteVersion } from "@/lib/release";
import config from "../sample-site/agent.config";
import { withoutFailsafe } from "./helpers/boot-failsafe";

// The boot sequence. This file uses Playwright's own `test`, so every page here starts as a first
// visit.

const DESKTOP = { width: 1440, height: 900 } as const;
const overlay = (page: Page) => page.locator('[data-region="boot"]');
const lines = (page: Page) => overlay(page).locator("li");
const boot = (page: Page) =>
  page.evaluate(() => document.documentElement.getAttribute("data-boot"));
const seen = (page: Page) => page.evaluate((key) => sessionStorage.getItem(key), BOOT_KEY);

// The head script and CSS show the overlay from the first paint, before the page has hydrated. A
// key or click skips it only once the island has moved `data-boot` from "" to `play`, so a test
// that skips the boot waits for that first. The boot lasts about a second, so the wait looks at every
// frame: an `expect` retries too slowly and can miss it.
const takenOver = (page: Page) =>
  page.waitForFunction(() => document.documentElement.getAttribute("data-boot") === "play");

// Opens `/` as a first visit and returns while the boot plays.
async function openPlaying(page: Page): Promise<void> {
  await withoutFailsafe(page);
  await page.goto("/", { waitUntil: "commit" });
  await takenOver(page);
}

// Shows every line and holds them, for a test that reads them: a replay under reduced motion.
async function openStill(page: Page): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.locator('[data-region="top-bar"] .brand').click();
  await expect(overlay(page)).toHaveAttribute("data-phase", "still");
}

// identity, content, tools and its two rows of names, input gate, mcp, model, limits, and release
// only while the repository is public.
const PUBLIC = config.repository.visibility === "public";
const ROWS = PUBLIC ? 10 : 9;

test.use({ viewport: DESKTOP });

test("a first visit plays the boot to its end, sets the key, assembles the board and opens the welcome", async ({
  page,
}) => {
  await openPlaying(page);
  await expect(overlay(page)).toBeVisible();
  await page.waitForFunction(
    (rows) => document.querySelectorAll('.boot[data-phase="play"] li').length === rows,
    ROWS,
  );
  // It leaves on its own, then the board assembles and the drawer opens on the welcome pane.
  await expect(overlay(page)).toBeHidden({ timeout: 6000 });
  expect(await seen(page)).toBe("1");
  await expect.poll(() => boot(page), { timeout: 4000 }).toBeNull();
  await expect(page.locator('[data-region="drawer"]')).toHaveAttribute("data-drawer", "open");
  await expect(page.locator('[data-region="context"] > *').first()).toHaveCSS("opacity", "1");
});

test("the lines say who and what the agent is, and claim nothing", async ({ page }) => {
  await openStill(page);
  await expect(overlay(page).locator(".boot__id")).toHaveText(config.identity.uri);
  // The release line reads the build's tag, and is there only while the repository is public.
  await expect(lines(page)).toHaveCount(ROWS);
  await expect(lines(page).first()).toContainText(config.identity.uri);
  await expect(lines(page).last()).toContainText(
    PUBLIC ? config.ui.boot.release : config.ui.boot.limits,
  );
  if (!PUBLIC) await expect(overlay(page)).not.toContainText(siteVersion);
  for (const word of ["ok", "ready", "armed", "signed", "tagged", "listening"]) {
    await expect(overlay(page)).not.toContainText(new RegExp(`\\b${word}\\b`));
  }
});

test("the lines arrive one boot-line apart, after boot-lead, with the bar moving by scaleX", async ({
  page,
}) => {
  // A collector installed before the page's scripts: the time each line is added.
  await page.addInitScript(() => {
    const times: number[] = [];
    const started: number[] = [];
    Object.assign(window, { __boot: { times, started } });
    new MutationObserver((records) => {
      for (const record of records) {
        if (
          record.type === "attributes" &&
          document.documentElement.getAttribute("data-boot") === "play"
        ) {
          started.push(performance.now());
        }
        for (const node of record.addedNodes) {
          if (node instanceof HTMLLIElement && node.closest(".boot") !== null) {
            times.push(performance.now());
          }
        }
      }
    }).observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-boot"],
    });
  });
  await withoutFailsafe(page);
  await page.goto("/", { waitUntil: "commit" });
  await page.waitForFunction(
    (rows) => (window as unknown as { __boot: { times: number[] } }).__boot.times.length === rows,
    ROWS,
  );
  const { times, started } = await page.evaluate(
    () => (window as unknown as { __boot: { times: number[]; started: number[] } }).__boot,
  );
  expect(times).toHaveLength(ROWS);
  expect(started).toHaveLength(1);
  // The times count from the overlay's first frame. A line due before the island took over comes at
  // the takeover. Timers are not frames, and a busy machine runs one late, but never early.
  const shownAt = await page.evaluate(
    (mark) => performance.getEntriesByName(mark)[0]?.startTime ?? 0,
    BOOT_MARK,
  );
  const takeover = (started[0] ?? 0) - shownAt;
  times.forEach((time, index) => {
    const due = Math.max(lineAt(index), takeover);
    expect(time - shownAt).toBeGreaterThan(due - 20);
    expect(time - shownAt).toBeLessThan(due + 200);
  });
  const bar = overlay(page).locator(".boot__bar i");
  await expect(bar).toHaveCSS("transition-duration", `${tokens.duration["boot-bar"] / 1000}s`);
  // The bar's last step, read where it holds.
  await openStill(page);
  await expect(bar).toHaveAttribute("style", /scaleX\(1\)/);
});

test("once per tab: a reload with the key set shows the board at once", async ({ page }) => {
  await openPlaying(page);
  await page.keyboard.press("Shift");
  expect(await seen(page)).toBe("1");
  await page.reload();
  await expect(overlay(page)).toBeHidden();
  expect(await boot(page)).toBeNull();
  // No assembly and no welcome after a reload: the idle page.
  await expect(page.locator('[data-region="drawer"]')).not.toHaveAttribute("data-drawer", "open");
});

test("any key skips it, and the key still does its own work", async ({ page }) => {
  await openPlaying(page);
  await page.keyboard.press("Tab");
  // At once, not at the sequence's own end, which sets the same attributes.
  expect(await boot(page)).toBe("assemble");
  await expect(overlay(page)).toHaveAttribute("data-done", "");
  await expect(overlay(page)).toBeHidden();
  expect(await seen(page)).toBe("1");
  // Tab moved focus to the first control, the skip link: the boot never consumes a key.
  await expect(page.locator(".skip-link")).toBeFocused();
});

test("/ skips it and still focuses the ask box with the slash in it", async ({ page }) => {
  await openPlaying(page);
  await page.keyboard.press("/");
  expect(await boot(page)).toBe("assemble");
  await expect(overlay(page)).toBeHidden();
  const input = page.locator('[data-region="ask"] input');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("/");
});

// A key pressed before hydration makes React hydrate inside that key's dispatch, so the boot starts
// after the key was pressed. Here the key is made early and delivered as the island takes over,
// which reproduces that order.
test("a key pressed before the island takes over still skips it", async ({ page }) => {
  await page.addInitScript(() => {
    const key = new KeyboardEvent("keydown", { key: "/", bubbles: true });
    const observer = new MutationObserver(() => {
      if (document.documentElement.getAttribute("data-boot") !== "play") return;
      observer.disconnect();
      document.body.dispatchEvent(key);
      Object.assign(window, { __afterKey: document.documentElement.getAttribute("data-boot") });
    });
    // The document, not <html>: an init script runs before <html> exists.
    observer.observe(document, { subtree: true, attributes: true, attributeFilter: ["data-boot"] });
  });
  await withoutFailsafe(page);
  await page.goto("/");
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __afterKey?: string }).__afterKey))
    .toBe("assemble");
  await expect(page.locator('[data-region="ask"] input')).toBeFocused();
  await expect(overlay(page)).toBeHidden();
});

// Before the island takes over, here because its scripts never arrive, no key can skip the boot.
// The hint then keeps its box but is not drawn.
test("before the island takes over the skip hint keeps its box but is not drawn", async ({
  page,
}) => {
  await page.route(/\/_next\/static\/.*\.js(\?|$)/, (route) => route.abort());
  await withoutFailsafe(page);
  await page.goto("/");
  await expect(overlay(page)).toBeVisible();
  expect(await boot(page)).toBe("");
  const hint = overlay(page).locator(".boot__skip");
  await expect(hint).toHaveCSS("visibility", "hidden");
  const box = await hint.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThan(0);
});

test("without the island the failsafe ends it, and the board is whole", async ({ page }) => {
  await page.route(/\/_next\/static\/.*\.js(\?|$)/, (route) => route.abort());
  await page.goto("/");
  await expect(overlay(page)).toBeHidden({ timeout: 6000 });
  expect(await boot(page)).toBeNull();
  await expect(page.locator('[data-region="context"] > *').first()).toHaveCSS("opacity", "1");
});

// A slow connection: the page is there first, and the welcome still opens once the island arrives.
test("an island that arrives after the failsafe leaves the page alone and opens the welcome", async ({
  page,
}) => {
  let arrive: () => void = () => {};
  const late = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  await page.route(/\/_next\/static\/.*\.js(\?|$)/, async (route) => {
    await late;
    await route.continue();
  });
  await page.goto("/", { waitUntil: "commit" });
  await expect(page.locator("html")).toHaveAttribute("data-welcome", "", { timeout: 6000 });
  await expect(overlay(page)).toBeHidden();
  arrive();
  await expect(page.locator('[data-region="drawer"]')).toHaveAttribute("data-drawer", "open");
  await expect(overlay(page)).toBeHidden();
  expect(await boot(page)).toBeNull();
  expect(await seen(page)).toBe("1");
});

// The hint must never show before a key can skip. The observer below presses one in the microtask
// after the commit that drew the hint, sooner than any real key could arrive.
test("the skip hint appears when the island takes over, and a key from then on skips", async ({
  page,
}) => {
  await page.addInitScript(() => {
    type Seen = { boot: string | null; phase: string | null; visibility: string; top: number };
    const seen: Seen[] = [];
    const state: { seen: Seen[]; afterKey?: string | null; focused?: boolean } = { seen };
    Object.assign(window, { __hint: state });
    const observer = new MutationObserver(() => {
      const hint = document.querySelector<HTMLElement>(".boot .boot__skip");
      const box = hint?.closest<HTMLElement>(".boot");
      if (hint == null || box == null || getComputedStyle(box).display === "none") return;
      const visibility = getComputedStyle(hint).visibility;
      seen.push({
        boot: document.documentElement.getAttribute("data-boot"),
        phase: box.getAttribute("data-phase"),
        visibility,
        top: hint.getBoundingClientRect().top,
      });
      if (visibility !== "visible") return;
      observer.disconnect();
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true }));
      state.afterKey = document.documentElement.getAttribute("data-boot");
      state.focused =
        document.activeElement === document.querySelector('[data-region="ask"] input');
    });
    observer.observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-boot", "data-phase"],
    });
  });
  await withoutFailsafe(page);
  await page.goto("/");
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __hint: { afterKey?: string } }).__hint.afterKey),
    )
    .toBe("assemble");
  const state = await page.evaluate(
    () =>
      (
        window as unknown as {
          __hint: {
            seen: { boot: string | null; phase: string | null; visibility: string; top: number }[];
            focused: boolean;
          };
        }
      ).__hint,
  );
  expect(state.focused).toBe(true);
  const last = state.seen.at(-1);
  expect(last?.visibility).toBe("visible");
  expect(last?.phase).toBe("play");
  for (const before of state.seen.slice(0, -1)) {
    expect(before.visibility).toBe("hidden");
    expect(before.phase).toBe("off");
    expect(before.top).toBe(last?.top);
  }
  await expect(overlay(page)).toBeHidden();
});

// The event is sent as the first line arrives, long before the sequence's own end, which also sets
// `assemble`.
for (const type of ["wheel", "touchmove"]) {
  test(`scrolling skips it: ${type}`, async ({ page }) => {
    await page.addInitScript((name) => {
      const observer = new MutationObserver(() => {
        const shown = document.querySelectorAll('.boot[data-phase="play"] li').length;
        if (shown === 0) return;
        observer.disconnect();
        document.body.dispatchEvent(new Event(name, { bubbles: true }));
        const after = document.documentElement.getAttribute("data-boot");
        Object.assign(window, { __scroll: { shown, after } });
      });
      observer.observe(document, { childList: true, subtree: true });
    }, type);
    // Not `openPlaying`: the scroll can end the boot before the test sees it play.
    await withoutFailsafe(page);
    await page.goto("/");
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __scroll?: object }).__scroll))
      .toMatchObject({ after: "assemble" });
    await expect(overlay(page)).toBeHidden();
    expect(await seen(page)).toBe("1");
  });
}

test("a click skips it, and the overlay takes no focus", async ({ page }) => {
  await openPlaying(page);
  await expect(overlay(page)).toHaveAttribute("aria-hidden", "true");
  expect(await overlay(page).locator("a, button, input, [tabindex]").count()).toBe(0);
  await overlay(page).click();
  expect(await boot(page)).toBe("assemble");
  await expect(overlay(page)).toBeHidden();
  expect(await seen(page)).toBe("1");
});

test("the board's regions assemble on the tokens: one assemble-stagger apart, each over assemble", async ({
  page,
}) => {
  await openPlaying(page);
  // Held at the start state behind the overlay.
  await expect(page.locator('[data-region="context"] > *').first()).toHaveCSS("opacity", "0");
  await overlay(page).click();
  expect(await boot(page)).toBe("assemble");
  const timing = await page.evaluate(() => {
    const elements = [
      ...document.querySelectorAll(
        '[data-region="context"] > *, .mid > *, [data-region="tools"] > *',
      ),
    ];
    return elements.map((element) => {
      const style = getComputedStyle(element);
      return {
        delay: style.transitionDelay.split(",").map((value) => value.trim()),
        duration: style.transitionDuration.split(",").map((value) => value.trim()),
      };
    });
  });
  expect(timing).toHaveLength(ASSEMBLY_ELEMENTS);
  timing.forEach((element, index) => {
    const stagger = (index * tokens.duration["assemble-stagger"]) / 1000;
    expect(element.duration.slice(0, 2)).toEqual(
      Array(2).fill(`${tokens.duration.assemble / 1000}s`),
    );
    expect(element.delay.slice(0, 2).map(parseFloat)).toEqual([stagger, stagger]);
  });
  await expect.poll(() => boot(page), { timeout: assemblyMs(ASSEMBLY_ELEMENTS) + 2000 }).toBeNull();
});

test.describe("under reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("it never plays, and the mark shows every line at once with no animation", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(overlay(page)).toBeHidden();
    expect(await boot(page)).toBeNull();
    await page.locator('[data-region="top-bar"] .brand').click();
    await expect(overlay(page)).toBeVisible();
    await expect(overlay(page)).toHaveAttribute("data-phase", "still");
    await expect(lines(page)).toHaveCount(ROWS);
    // The board is not held behind it.
    expect(await boot(page)).toBeNull();
    const running = await page.evaluate(() =>
      document
        .getAnimations()
        .filter((animation) => {
          const target = (animation.effect as KeyframeEffect | null)?.target;
          return target instanceof Element && target.closest(".boot") !== null;
        })
        .map((animation) => animation.effect?.getComputedTiming().duration),
    );
    expect(running).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(overlay(page)).toBeHidden();
  });

  // The replay leaves the board alone here, so an open drawer is still open once it is dismissed.
  test("a replay leaves an open drawer open, by the mark and by /replay", async ({ page }) => {
    await page.goto("/?state=answer");
    const drawer = page.locator('[data-region="drawer"]');
    await expect(drawer).toHaveAttribute("data-drawer", "open");
    await page.locator('[data-region="top-bar"] .brand').click();
    await expect(overlay(page)).toHaveAttribute("data-phase", "still");
    await expect(drawer).toHaveAttribute("data-drawer", "open");
    // Shift skips it and does nothing else; Escape would also close the drawer.
    await page.keyboard.press("Shift");
    await expect(overlay(page)).toBeHidden();
    await expect(drawer).toHaveAttribute("data-drawer", "open");

    const input = page.locator('[data-region="ask"] input');
    await input.fill("/replay");
    await input.press("Enter");
    await expect(overlay(page)).toHaveAttribute("data-phase", "still");
    await page.keyboard.press("Shift");
    await expect(overlay(page)).toBeHidden();
    await expect(drawer).toHaveAttribute("data-drawer", "open");
  });
});

test("a fixture state other than boot never plays it; the boot state holds the frame", async ({
  page,
}) => {
  await page.goto("/?state=idle");
  await expect(overlay(page)).toBeHidden();
  expect(await boot(page)).toBeNull();

  await page.goto("/?state=boot");
  await expect(overlay(page)).toBeVisible();
  await expect(overlay(page)).toHaveAttribute("data-phase", "hold");
  await expect(lines(page)).toHaveCount(BOOT_FRAME.lines);
  await expect(overlay(page).locator(".boot__bar i")).toHaveAttribute("style", /scaleX\(0\.75\)/);
  // Held: nothing moves on, and the key is never set by a held frame.
  await page.waitForTimeout(tokens.duration["boot-lead"] + 10 * tokens.duration["boot-line"]);
  await expect(lines(page)).toHaveCount(BOOT_FRAME.lines);
  expect(await seen(page)).toBeNull();
});

test("the mark replays the boot, ignoring the key", async ({ page }) => {
  await openPlaying(page);
  await overlay(page).click();
  await expect(overlay(page)).toBeHidden();
  await expect.poll(() => boot(page), { timeout: 4000 }).toBeNull();
  await page.locator('[data-region="top-bar"] .brand').click();
  await expect(overlay(page)).toBeVisible();
  expect(await boot(page)).toBe("play");
  // The click that asked for it did not skip it, and the replay closed the drawer.
  await expect(lines(page).first()).toBeVisible();
  await expect(page.locator('[data-region="drawer"]')).not.toHaveAttribute("data-drawer", "open");
  await expect(overlay(page)).toBeHidden({ timeout: 6000 });
});

test("/replay replays it from the ask box", async ({ page }) => {
  await openPlaying(page);
  await overlay(page).click();
  await expect.poll(() => boot(page), { timeout: 4000 }).toBeNull();
  const input = page.locator('[data-region="ask"] input');
  await input.fill("/replay");
  await input.press("Enter");
  await expect(overlay(page)).toBeVisible();
  expect(await boot(page)).toBe("play");
  // The Enter that asked for it did not skip it.
  await expect(lines(page).first()).toBeVisible();
  await expect(overlay(page)).toBeHidden({ timeout: 6000 });
});

test("the mark does not replay it while a run is in progress", async ({ page }) => {
  // The state route's running preset holds a run mid-step, which is what in progress means.
  await page.goto("/?state=running");
  await expect(page.locator('main[data-region="board"]')).toHaveAttribute("data-run", "running");
  await page.locator('[data-region="top-bar"] .brand').click();
  await page.waitForTimeout(tokens.duration["boot-lead"] + tokens.duration["boot-line"]);
  await expect(overlay(page)).toBeHidden();
  expect(await boot(page)).toBeNull();
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("the board is there and the overlay is not", async ({ page }) => {
    await page.goto("/");
    await expect(overlay(page)).toBeHidden();
    expect(await page.locator("html").getAttribute("data-boot")).toBeNull();
    await expect(page.locator('[data-region="context"] > *').first()).toHaveCSS("opacity", "1");
    await expect(page.locator('[data-region="tools"]')).toBeVisible();
  });
});

// Each value takes the signal colour of the board part its line names, `release` stays
// text-primary, and the mark is amber. Colours are compared as the browser resolves them.
async function resolved(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  }, token);
}

const SIGNALS = [
  ["agent", "--color-signal-agent"],
  ["context", "--color-signal-context"],
  ["tool", "--color-signal-tool"],
  ["eval", "--color-signal-eval"],
] as const;

async function valueColours(page: Page): Promise<readonly (readonly [string | null, string])[]> {
  return lines(page).evaluateAll((items) =>
    items.flatMap((item) => {
      const value = item.querySelector(".r");
      if (value === null || (value.textContent ?? "") === "") return [];
      return [[value.getAttribute("data-k"), getComputedStyle(value).color] as const];
    }),
  );
}

test("the boot's values carry the colours of the parts they name, and the mark is amber", async ({
  page,
}) => {
  await openStill(page);
  await expect(lines(page)).toHaveCount(ROWS);
  const tokenOf = new Map<string | null, string>([
    [null, await resolved(page, "--color-text-primary")],
  ]);
  for (const [signal, token] of SIGNALS) tokenOf.set(signal, await resolved(page, token));
  const colours = await valueColours(page);
  // identity, content, tools, input gate, mcp, model, limits, and release only while the repository
  // is public.
  expect(colours.map(([signal]) => signal)).toEqual([
    "agent",
    "context",
    "tool",
    "eval",
    "tool",
    "agent",
    "agent",
    ...(PUBLIC ? [null] : []),
  ]);
  for (const [signal, colour] of colours) expect(colour, String(signal)).toBe(tokenOf.get(signal));
  await expect(overlay(page).locator(".boot__id .mark")).toHaveCSS(
    "color",
    tokenOf.get("agent") ?? "",
  );

  // The held frame draws the same colours.
  await page.goto("/?state=boot");
  await expect(overlay(page)).toHaveAttribute("data-phase", "hold");
  const held = await valueColours(page);
  expect(held.map(([signal]) => signal)).toEqual(["agent", "context", "tool", "eval"]);
  for (const [signal, colour] of held) expect(colour, String(signal)).toBe(tokenOf.get(signal));
  await expect(overlay(page).locator(".boot__id .mark")).toHaveCSS(
    "color",
    tokenOf.get("agent") ?? "",
  );
});
