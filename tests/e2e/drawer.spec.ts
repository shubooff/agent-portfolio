import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "./helpers/boot-seen";
import config from "../sample-site/agent.config";
import { tokens } from "@/lib/motion/tokens";

// On desktop and tablet the closed drawer is its tab bar alone, so nothing in its panels takes
// focus: a focused control below the bar would make the browser scroll the board. On a phone the
// drawer is always open and its controls stay in the tab order.

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 820, height: 1180 },
]) {
  test(`Tab never enters the closed drawer's panels at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await expect(page.locator('[data-region="drawer"]')).toHaveAttribute("data-drawer", "closed");
    const drawer = await page.locator('[data-region="drawer"]').boundingBox();

    // More presses than the page has focusable controls, so the walk passes the drawer's bar.
    const count = await page.evaluate(
      () => document.querySelectorAll("a[href], button, input, [tabindex]").length,
    );
    for (let press = 0; press < count + 2; press += 1) {
      await page.keyboard.press("Tab");
      const where = await page.evaluate(() => {
        const active = document.activeElement;
        const board = document.querySelector<HTMLElement>('[data-region="board"]');
        return {
          inPanels: Boolean(active?.closest(".drawer__b")),
          label: active?.textContent?.trim().slice(0, 40) ?? "",
          boardTop: board?.scrollTop ?? -1,
          pageTop: window.scrollY,
        };
      });
      expect(where.inPanels, `press ${press + 1} focused "${where.label}"`).toBe(false);
      expect(where.boardTop, `board scrolled at press ${press + 1}`).toBe(0);
      expect(where.pageTop, `page scrolled at press ${press + 1}`).toBe(0);
    }
    expect(await page.locator('[data-region="drawer"]').boundingBox()).toEqual(drawer);
  });
}

test("at 390 the drawer is open and its start chips are in the tab order", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const chip = page.locator('[data-region="drawer"] #panel-answer [data-chip-id]').first();
  await expect(chip).toBeVisible();
  await chip.focus();
  await expect(chip).toBeFocused();
});

const DESKTOP = { width: 1440, height: 900 };
const drawerSel = '[data-region="drawer"]';

// Effective opacity: the element's own times every ancestor's.
async function effectiveOpacity(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    let opacity = 1;
    for (let node = document.querySelector(sel); node; node = node.parentElement) {
      opacity *= parseFloat(getComputedStyle(node).opacity);
    }
    return opacity;
  }, selector);
}

async function settled(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(
      document
        .querySelector('[data-region="drawer"]')
        ?.getAnimations({ subtree: false })
        .map((animation) => animation.finished) ?? [],
    ),
  );
}

const COLUMNS = ".board > :is(.ctx, .mid, .tools)";

/** Waits until no transition runs inside the three columns, the drawer's `--behind` included. */
async function columnsSettled(page: Page): Promise<void> {
  await page.evaluate(async (sel) => {
    const cols = [...document.querySelectorAll(sel)];
    for (;;) {
      const running = document
        .getAnimations()
        .filter(
          (a) =>
            a instanceof CSSTransition &&
            cols.some((c) => c.contains((a.effect as KeyframeEffect | null)?.target ?? null)),
        );
      if (running.length === 0) return;
      await Promise.all(running.map((a) => a.finished.catch(() => undefined)));
    }
  }, COLUMNS);
}

/** Every colour the columns paint: each element's text colour and text fill, and each element's
 * and drawn pseudo-element's background and border colours, in document order. */
function painted(page: Page): Promise<string[]> {
  return page.evaluate((sel) => {
    const out: string[] = [];
    let index = 0;
    for (const column of document.querySelectorAll(sel)) {
      for (const element of [column, ...column.querySelectorAll("*")]) {
        index += 1;
        for (const pseudo of [null, "::before", "::after"]) {
          const style = getComputedStyle(element, pseudo);
          if (pseudo !== null && style.content === "none") continue;
          const at = `${index} ${element.tagName.toLowerCase()}.${element.getAttribute("class") ?? ""}${pseudo ?? ""}`;
          for (const property of [
            "color",
            "-webkit-text-fill-color",
            "background-color",
            "border-top-color",
            "border-right-color",
            "border-bottom-color",
            "border-left-color",
          ])
            out.push(`${at} ${property} ${style.getPropertyValue(property)}`);
        }
      }
    }
    return out;
  }, COLUMNS);
}

type Move = { started: number; late: string[]; landed: string[]; final: string[] };

/** Runs `act`, which opens or closes the drawer, and watches the columns from the frame its
 * attribute changes: how many transitions inside start then, any that starts later (a colour
 * chasing another), the colours `dim` and two frames later, and the colours once all is still. */
async function watchMove(page: Page, act: () => Promise<void>): Promise<Move> {
  await page.evaluate(
    ({ sel, dim }) => {
      const cols = [...document.querySelectorAll(sel)];
      const drawer = document.querySelector('[data-region="drawer"]');
      if (drawer === null) throw new Error("no drawer");
      const inside = (a: Animation): boolean =>
        a instanceof CSSTransition &&
        cols.some((c) => c.contains((a.effect as KeyframeEffect | null)?.target ?? null));
      const paint = (): string[] => {
        const out: string[] = [];
        let index = 0;
        for (const column of cols) {
          for (const element of [column, ...column.querySelectorAll("*")]) {
            index += 1;
            for (const pseudo of [null, "::before", "::after"]) {
              const style = getComputedStyle(element, pseudo);
              if (pseudo !== null && style.content === "none") continue;
              const at = `${index} ${element.tagName.toLowerCase()}.${element.getAttribute("class") ?? ""}${pseudo ?? ""}`;
              for (const property of [
                "color",
                "-webkit-text-fill-color",
                "background-color",
                "border-top-color",
                "border-right-color",
                "border-bottom-color",
                "border-left-color",
              ])
                out.push(`${at} ${property} ${style.getPropertyValue(property)}`);
            }
          }
        }
        return out;
      };
      const result = new Promise<{ started: number; late: string[]; landed: string[] }>(
        (resolve) => {
          const observer = new MutationObserver(() => {
            observer.disconnect();
            const first = new Set(document.getAnimations().filter(inside));
            const late = new Set<string>();
            // Timed from the frame the transitions start in, on the clock they run by: a loaded
            // test machine can stall frames, which is not the page's doing.
            let t0: number | null = null;
            const frame = (now: number): void => {
              t0 ??= now;
              for (const a of document.getAnimations()) {
                if (!inside(a) || first.has(a)) continue;
                const target = (a.effect as KeyframeEffect | null)?.target;
                late.add(
                  `${target?.getAttribute("class") ?? ""} ${(a as CSSTransition).transitionProperty}`,
                );
              }
              // Two frames of slack at 60 Hz.
              if (now - t0 >= dim + 34) {
                resolve({ started: first.size, late: [...late], landed: paint() });
                return;
              }
              requestAnimationFrame(frame);
            };
            requestAnimationFrame(frame);
          });
          observer.observe(drawer, { attributeFilter: ["data-drawer"] });
        },
      );
      Reflect.set(window, "__move", result);
    },
    { sel: COLUMNS, dim: tokens.duration.dim },
  );
  await act();
  const watched = await page.evaluate(
    () => Reflect.get(window, "__move") as Promise<Omit<Move, "final">>,
  );
  await columnsSettled(page);
  return { ...watched, final: await painted(page) };
}

test.describe("the drawer's tablist", () => {
  test.use({ viewport: DESKTOP });

  test("is a tablist whose arrows, Home and End move the selection and the tab stop", async ({
    page,
  }) => {
    await page.goto("/");
    const tablist = page.getByRole("tablist");
    await expect(tablist).toHaveCount(1);
    const tabs = tablist.getByRole("tab");
    await expect(tabs).toHaveCount(4);
    for (const tab of await tabs.all()) {
      const panel = await tab.getAttribute("aria-controls");
      await expect(page.locator(`#${panel}`)).toHaveAttribute("role", "tabpanel");
      await expect(page.locator(`#${panel}`)).toHaveAttribute(
        "aria-labelledby",
        (await tab.getAttribute("id")) ?? "",
      );
    }
    await tabs.first().focus();
    await page.keyboard.press("ArrowRight");
    await expect(tabs.nth(1)).toBeFocused();
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(tabs.nth(1)).toHaveAttribute("tabindex", "0");
    await expect(tabs.first()).toHaveAttribute("tabindex", "-1");
    await expect(page.locator("#panel-trace")).toBeVisible();
    await expect(page.locator("#panel-answer")).toBeHidden();
    await page.keyboard.press("End");
    await expect(tabs.nth(3)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("ArrowRight");
    await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("ArrowLeft");
    await expect(tabs.nth(3)).toBeFocused();
    await page.keyboard.press("Home");
    await expect(tabs.first()).toBeFocused();
    // Selecting a tab opens the drawer on it.
    await expect(page.locator(drawerSel)).toHaveAttribute("data-drawer", "open");
  });

  test("passes axe, closed and open", async ({ page }) => {
    await page.goto("/");
    const closed = await new AxeBuilder({ page }).include(drawerSel).analyze();
    expect(closed.violations).toEqual([]);
    await page.getByRole("button", { name: config.ui.drawer.toggle }).click();
    await settled(page);
    const open = await new AxeBuilder({ page }).include(drawerSel).analyze();
    expect(open.violations).toEqual([]);
  });
});

for (const viewport of [DESKTOP, { width: 820, height: 1180 }]) {
  test.describe(`opening and closing at ${viewport.width}`, () => {
    test.use({ viewport });

    test("the toggle opens it by transform alone, to a height between 260 px and the cap, and closes it", async ({
      page,
    }) => {
      await page.goto("/");
      const drawer = page.locator(drawerSel);
      const toggle = page.getByRole("button", { name: config.ui.drawer.toggle });
      expect(await drawer.evaluate((el) => getComputedStyle(el).transitionProperty)).toBe(
        "transform",
      );
      await toggle.click();
      await expect(drawer).toHaveAttribute("data-drawer", "open");
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      // Focus moves to the selected tab.
      await expect(page.getByRole("tab", { selected: true })).toBeFocused();
      await settled(page);
      const open = await drawer.evaluate((el) => ({
        height: el.getBoundingClientRect().height,
        transform: getComputedStyle(el).transform,
        board: el.parentElement?.clientHeight ?? 0,
        fixed: getComputedStyle(el).position === "fixed",
      }));
      expect(open.transform).toBe("none");
      expect(open.height).toBeGreaterThanOrEqual(260);
      const over = open.fixed ? viewport.height - 56 : open.board;
      expect(open.height).toBeLessThanOrEqual(Math.max(320, Math.round(over * 0.64)));
      // The open drawer's bottom is the viewport's: it rises from the bottom edge.
      const box = await drawer.boundingBox();
      expect(Math.round((box?.y ?? 0) + (box?.height ?? 0))).toBe(viewport.height);

      await toggle.click();
      await expect(drawer).toHaveAttribute("data-drawer", "closed");
      await settled(page);
      // Closed, only the bar shows and focus is back on the opener, the toggle.
      const closed = await drawer.boundingBox();
      expect(Math.round(closed?.y ?? 0)).toBe(viewport.height - 52);
      await expect(toggle).toBeFocused();
      await expect(page.locator("#panel-answer")).not.toBeInViewport();
    });

    test("Esc closes it, but not from the ask box; a click on the board outside it closes it", async ({
      page,
    }) => {
      await page.goto("/");
      const drawer = page.locator(drawerSel);
      await page.getByRole("tab", { name: "Colophon" }).click();
      await expect(drawer).toHaveAttribute("data-drawer", "open");
      const ask = page.getByRole("textbox", { name: config.ui.ask.label });
      await ask.focus();
      await page.keyboard.press("Escape");
      await expect(drawer).toHaveAttribute("data-drawer", "open");
      await page.getByRole("tab", { name: "Colophon" }).focus();
      await page.keyboard.press("Escape");
      await expect(drawer).toHaveAttribute("data-drawer", "closed");
      // Focus returns to the element that opened it: here the tab it was opened from.
      await expect(page.getByRole("tab", { name: "Colophon" })).toBeFocused();

      await page.getByRole("tab", { name: "Answer" }).click();
      await expect(drawer).toHaveAttribute("data-drawer", "open");
      // A click on a control of the board does not close it; one on the board's empty space does.
      await ask.click();
      await expect(drawer).toHaveAttribute("data-drawer", "open");
      await page.locator('[data-region="gate"]').click({ position: { x: 4, y: 4 } });
      await expect(drawer).toHaveAttribute("data-drawer", "closed");
    });

    // `Element.checkVisibility` needs Safari 17.4, and Next.js's default targets include Safari
    // 16.4. Without it, Esc and the outside click must still close the drawer.
    test("Esc and an outside click close it where Element.checkVisibility does not exist", async ({
      page,
    }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript(() => {
        Reflect.deleteProperty(Element.prototype, "checkVisibility");
      });
      await page.goto("/");
      expect(await page.evaluate(() => "checkVisibility" in Element.prototype)).toBe(false);
      const drawer = page.locator(drawerSel);
      await page.getByRole("tab", { name: "Colophon" }).click();
      await expect(drawer).toHaveAttribute("data-drawer", "open");
      await page.keyboard.press("Escape");
      await expect(drawer).toHaveAttribute("data-drawer", "closed");

      await page.getByRole("tab", { name: "Answer" }).click();
      await expect(drawer).toHaveAttribute("data-drawer", "open");
      await page.locator('[data-region="gate"]').click({ position: { x: 4, y: 4 } });
      await expect(drawer).toHaveAttribute("data-drawer", "closed");
      expect(errors).toEqual([]);
    });

    // Behind the open drawer the columns recede by their frames, never by an opacity, so every word
    // stays readable (contrast.spec.ts measures them). `--behind` moves from 0 to 1 over `dim`; a
    // colour with a transition of its own runs it once, from the same frame.
    test.describe("the board behind it", () => {
      test.use({ reducedMotion: "no-preference" });

      test("recedes over the dim token, and nothing in it is made transparent", async ({
        page,
      }) => {
        await page.goto("/");
        await columnsSettled(page);
        await page.getByRole("button", { name: config.ui.drawer.toggle }).click();
        const moving = await page.evaluate((sel) => {
          const cols = [...document.querySelectorAll(sel)];
          return document
            .getAnimations()
            .filter(
              (a): a is CSSTransition =>
                a instanceof CSSTransition && a.transitionProperty === "--behind",
            )
            .map((a) => ({
              column: cols.indexOf((a.effect as KeyframeEffect | null)?.target as Element),
              duration: a.effect?.getTiming().duration,
              easing: a.effect?.getTiming().easing,
            }));
        }, COLUMNS);
        expect(moving.map((m) => m.column).sort()).toEqual([0, 1, 2]);
        for (const m of moving) {
          expect(m.duration).toBe(tokens.duration.dim);
          expect(m.easing).toBe(tokens.easing.standard);
        }

        await columnsSettled(page);
        const behind = await page.evaluate(
          (sel) =>
            [...document.querySelectorAll(sel)].map((c) =>
              getComputedStyle(c).getPropertyValue("--behind"),
            ),
          COLUMNS,
        );
        expect(behind).toEqual(["1", "1", "1"]);
        for (const region of ["context", "ask", "gate", "agent", "timeline", "tools"]) {
          expect(await effectiveOpacity(page, `[data-region="${region}"]`)).toBe(1);
        }
        expect(await effectiveOpacity(page, drawerSel)).toBe(1);
      });

      // No colour chases `--behind`: every transition inside the columns starts in the frame the
      // drawer's attribute changes, and none starts later.
      for (const way of ["opens", "closes"] as const) {
        test(`as it ${way}, every colour inside starts at once and lands within dim`, async ({
          page,
        }) => {
          await page.goto("/");
          const toggle = page.getByRole("button", { name: config.ui.drawer.toggle });
          if (way === "closes") {
            await toggle.click();
            await expect(page.locator(drawerSel)).toHaveAttribute("data-drawer", "open");
          }
          // Keyboard, with the pointer out of the board: a card's hover is not the drawer's doing.
          await page.mouse.move(0, 0);
          await columnsSettled(page);
          const move = await watchMove(page, () => toggle.press("Enter"));
          expect(move.late).toEqual([]);
          expect(move.started).toBeGreaterThan(0);
          expect(move.landed.length).toBeGreaterThan(100);
          expect(move.landed).toEqual(move.final);
        });
      }

      // A run asked from the open drawer closes it in the same render that sets the run's tool
      // cards quiet. The cards fade on their own tokens from that frame, while the board comes
      // forward.
      test("a follow-up asked from the open drawer starts its cards' quiet fade at once", async ({
        page,
      }) => {
        await page.goto("/?state=answer");
        await expect(page.locator(drawerSel)).toHaveAttribute("data-drawer", "open");
        await columnsSettled(page);
        const fade = await page.evaluate(async () => {
          const tools = document.querySelector(".board > .tools");
          const chip = document.querySelector<HTMLElement>(
            '#panel-answer .follow [data-chip-id="contact"]',
          );
          if (tools === null || chip === null) throw new Error("no tool column or follow-up chip");
          const before = new Map(
            [...tools.querySelectorAll(".tool")].map((card) => [card, card.getAttribute("data-s")]),
          );
          return new Promise<{ card: string; property: string; duration: unknown }[]>((resolve) => {
            const observer = new MutationObserver(() => {
              const quiet = [...before].filter(
                ([card, s]) => s !== "quiet" && card.getAttribute("data-s") === "quiet",
              );
              if (quiet.length === 0) return;
              observer.disconnect();
              // Read in the same task the attribute changed: the transitions a style change
              // starts exist as soon as the style is computed.
              const running = document
                .getAnimations()
                .filter((a): a is CSSTransition => a instanceof CSSTransition);
              resolve(
                quiet.flatMap(([card]) =>
                  running
                    .filter((a) => (a.effect as KeyframeEffect | null)?.target === card)
                    .map((a) => ({
                      card: card.getAttribute("data-tool") ?? "",
                      property: a.transitionProperty,
                      duration: a.effect?.getTiming().duration,
                    })),
                ),
              );
            });
            observer.observe(tools, { subtree: true, attributeFilter: ["data-s"] });
            chip.click();
          });
        });
        expect(await page.locator(drawerSel).getAttribute("data-drawer")).toBe("closed");
        const cards = [...new Set(fade.map((f) => f.card))];
        expect(cards.length).toBeGreaterThan(0);
        for (const card of cards) {
          for (const property of ["background-color", "border-top-color"]) {
            expect(
              fade.find((f) => f.card === card && f.property === property)?.duration,
              `${card} ${property}`,
            ).toBe(tokens.duration.dim);
          }
        }
      });

      test("the approval pulse keeps its period while the drawer moves", async ({ page }) => {
        await page.goto("/?state=answer&fixture=contact-run");
        const drawer = page.locator(drawerSel);
        await expect(page.locator('.tool[data-s="awaiting"]')).toHaveCount(1);
        await expect(drawer).toHaveAttribute("data-drawer", "open");
        await columnsSettled(page);
        const durations = await page.evaluate(async (sel) => {
          const cols = [...document.querySelectorAll(sel)];
          const card = document.querySelector('.tool[data-s="awaiting"]');
          const toggle = document.querySelector<HTMLElement>(".dtog");
          if (card === null || toggle === null) throw new Error("no awaiting card or toggle");
          toggle.click();
          const seen: string[] = [];
          const start = performance.now();
          while (performance.now() - start < 500) {
            await new Promise((r) => requestAnimationFrame(r));
            const pulses = document.getAnimations().filter((a): a is CSSAnimation => {
              const target = (a.effect as KeyframeEffect | null)?.target ?? null;
              return (
                a instanceof CSSAnimation &&
                a.animationName.startsWith("await") &&
                cols.some((c) => c.contains(target))
              );
            });
            // A pulse whose duration computes to 0 is not an animation at all: it is gone.
            if (pulses.length === 0) seen.push("no pulse");
            for (const a of pulses)
              seen.push(`${a.animationName} ${a.playState} ${a.effect?.getTiming().duration}`);
          }
          return [...new Set(seen)];
        }, COLUMNS);
        expect(durations.length).toBeGreaterThan(0);
        for (const d of durations)
          expect(d).toMatch(new RegExp(`^await\\S* running ${tokens.duration.status}$`));
      });

      // An engine without `@property` (Firefox before 128) never transitions `--behind`. The
      // columns declare it 0, so they must still reach the same colours, closed and open.
      test("draws the same without @property, closed and open", async ({ page }) => {
        await page.goto("/");
        const drawer = page.locator(drawerSel);
        const toggle = page.getByRole("button", { name: config.ui.drawer.toggle });
        await columnsSettled(page);
        const front = await painted(page);
        await toggle.click();
        await expect(drawer).toHaveAttribute("data-drawer", "open");
        await columnsSettled(page);
        const behind = await painted(page);
        await toggle.click();
        await expect(drawer).toHaveAttribute("data-drawer", "closed");
        await columnsSettled(page);

        const removed = await page.evaluate(() => {
          let count = 0;
          for (const sheet of document.styleSheets) {
            for (let i = sheet.cssRules.length - 1; i >= 0; i -= 1) {
              const rule = sheet.cssRules[i];
              if (rule instanceof CSSPropertyRule && rule.name === "--behind") {
                sheet.deleteRule(i);
                count += 1;
              }
            }
          }
          return count;
        });
        expect(removed).toBe(1);
        // The pointer is left where the toggle was, which over a closed drawer is a tool card's hover.
        await page.mouse.move(0, 0);
        await columnsSettled(page);
        expect(await painted(page)).toEqual(front);
        await toggle.click();
        await expect(drawer).toHaveAttribute("data-drawer", "open");
        await columnsSettled(page);
        expect(await painted(page)).toEqual(behind);
      });
    });

    test("is not a focus trap: Tab leaves it", async ({ page }) => {
      await page.goto("/");
      await page.getByRole("button", { name: config.ui.drawer.toggle }).click();
      await expect(page.getByRole("tab", { selected: true })).toBeFocused();
      let left = false;
      for (let press = 0; press < 40 && !left; press += 1) {
        await page.keyboard.press("Tab");
        left = await page.evaluate(
          () => !document.activeElement?.closest('[data-region="drawer"]'),
        );
      }
      expect(left).toBe(true);
    });
  });
}

// A drawer opened by a run has no opener, so closing it returns focus to the selected tab, never to
// an element that opened it before the run. The fixture is held back until the visitor has opened
// and closed the drawer.
test.describe("focus after a run-driven open", () => {
  test.use({ viewport: DESKTOP });

  test("Esc returns focus to the selected tab, not to an earlier opener", async ({ page }) => {
    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/e2e/fixtures/**", async (route) => {
      await held;
      await route.continue();
    });
    await page.goto("/?state=answer");
    const drawer = page.locator(drawerSel);
    const toggle = page.getByRole("button", { name: config.ui.drawer.toggle });
    await toggle.click();
    await expect(drawer).toHaveAttribute("data-drawer", "open");
    await toggle.click();
    await expect(drawer).toHaveAttribute("data-drawer", "closed");
    await expect(toggle).toBeFocused();

    release();
    await expect(page.locator('main[data-region="board"]')).toHaveAttribute("data-run", "finished");
    await expect(drawer).toHaveAttribute("data-drawer", "open");
    const chip = page.locator(`${drawerSel} #panel-answer .follow [data-chip-id]`).first();
    await chip.focus();
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveAttribute("data-drawer", "closed");
    await expect(page.getByRole("tab", { name: "Answer" })).toBeFocused();
  });
});

test.describe("under reduced motion", () => {
  test.use({ viewport: DESKTOP, reducedMotion: "reduce" });

  test("the drawer opens and closes at once and no card animates", async ({ page }) => {
    await page.goto("/?state=answer");
    const drawer = page.locator(drawerSel);
    await expect(drawer).toHaveAttribute("data-drawer", "open");
    const animations = await page.evaluate(
      () =>
        document.querySelector('[data-region="drawer"]')?.getAnimations({ subtree: true }).length,
    );
    expect(animations).toBe(0);
    expect(await drawer.evaluate((el) => getComputedStyle(el).transform)).toBe("none");
    await page.getByRole("button", { name: config.ui.drawer.toggle }).click();
    // No transition: the closed transform holds as soon as the attribute does.
    await expect(drawer).toHaveAttribute("data-drawer", "closed");
    expect(await drawer.evaluate((el) => getComputedStyle(el).transform)).not.toBe("none");
    expect(await drawer.evaluate((el) => el.getAnimations().length)).toBe(0);
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("it is in the page flow, always expanded, with no toggle, and its tabs still switch", async ({
    page,
  }) => {
    await page.goto("/");
    const drawer = page.locator(drawerSel);
    expect(await drawer.evaluate((el) => getComputedStyle(el).position)).toBe("static");
    await expect(page.getByRole("button", { name: config.ui.drawer.toggle })).toBeHidden();
    await expect(page.locator("#panel-answer")).toBeVisible();
    await page.getByRole("tab", { name: "MCP" }).click();
    await expect(page.locator("#panel-mcp")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#panel-mcp")).toBeVisible();
    // Nothing dims.
    expect(await effectiveOpacity(page, '[data-region="context"]')).toBe(1);
  });
});
