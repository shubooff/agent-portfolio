import config from "../sample-site/agent.config";
import { tokens } from "@/lib/motion/tokens";
import { expect, test, type Page } from "./helpers/boot-seen";

// A quiet card dims its frame, never its words: every word on it reaches WCAG AA, 4.5:1, at every
// board width. The tests at the end of this file measure the board behind the open drawer.

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 820, height: 1180 },
  { width: 390, height: 844 },
];

// The states that draw quiet cards, with how many each has at least.
const STATES = [
  { state: "running", quiet: 2 },
  { state: "mcp", quiet: 12 },
];

type Measured = { label: string; text: string; ratio: number };

// Only from 768 px: a phone dims nothing behind its drawer.
async function closeDrawer(page: Page): Promise<void> {
  if ((page.viewportSize()?.width ?? 0) < 768) return;
  const drawer = page.locator('[data-region="drawer"]');
  if ((await drawer.getAttribute("data-drawer")) !== "open") return;
  await page.getByRole("tab", { selected: true }).focus();
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveAttribute("data-drawer", "closed");
}

/** Every visible word inside the elements `scope` selects, with its contrast against what is
 * drawn behind it. Computed here because axe reports text under the wire layer as `incomplete`
 * and never measures it: each ancestor's background and opacity is composited, from the page's
 * canvas up. */
function measureWords(page: Page, scope: string): Promise<Measured[]> {
  return page.evaluate((scope) => {
    type Rgba = [number, number, number, number];
    const parse = (value: string): Rgba => {
      // A colour in the middle of a transition computes in Oklab.
      const oklab = /oklab\(([^)]+)\)/.exec(value);
      if (oklab?.[1] !== undefined) {
        const [l = 0, a = 0, b = 0, alpha = 1] = oklab[1]
          .split(/[\s/]+/)
          .filter(Boolean)
          .map(Number);
        const lc = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
        const mc = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
        const sc = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
        const encode = (v: number): number => {
          const c = Math.min(1, Math.max(0, v));
          return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
        };
        return [
          encode(4.0767416621 * lc - 3.3077115913 * mc + 0.2309699292 * sc),
          encode(-1.2684380046 * lc + 2.6097574011 * mc - 0.3413193965 * sc),
          encode(-0.0041960863 * lc - 0.7034186147 * mc + 1.707614701 * sc),
          alpha,
        ];
      }
      const srgb = /color\(srgb ([^)]+)\)/.exec(value);
      if (srgb?.[1] !== undefined) {
        const [r = 0, g = 0, b = 0, a = 1] = srgb[1]
          .split(/[\s/]+/)
          .filter(Boolean)
          .map(Number);
        return [r * 255, g * 255, b * 255, a];
      }
      const rgb = /rgba?\(([^)]+)\)/.exec(value);
      if (rgb?.[1] === undefined) throw new Error(`unparsed colour ${value}`);
      const [r = 0, g = 0, b = 0, a = 1] = rgb[1]
        .split(/[\s,/]+/)
        .filter(Boolean)
        .map(Number);
      return [r, g, b, a];
    };
    const over = (top: Rgba, under: Rgba): Rgba => [
      top[0] * top[3] + under[0] * (1 - top[3]),
      top[1] * top[3] + under[1] * (1 - top[3]),
      top[2] * top[3] + under[2] * (1 - top[3]),
      1,
    ];
    const fade = (group: Rgba, under: Rgba, opacity: number): Rgba =>
      over([group[0], group[1], group[2], opacity], under);
    const luminance = (c: Rgba): number => {
      const f = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
    };
    const ratio = (a: Rgba, b: Rgba): number => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
    };
    // The colour seen at `chain`'s last element: `leaf` drawn over every ancestor's background,
    // each ancestor's opacity applied to everything inside it.
    const seen = (chain: Element[], i: number, under: Rgba, leaf: Rgba): Rgba => {
      const element = chain[i];
      if (element === undefined) return over(leaf, under);
      const style = getComputedStyle(element);
      const inside = seen(chain, i + 1, over(parse(style.backgroundColor), under), leaf);
      return fade(inside, under, Number(style.opacity));
    };
    const canvas = parse(getComputedStyle(document.documentElement).backgroundColor);
    const base: Rgba = canvas[3] === 0 ? [255, 255, 255, 1] : canvas;
    const out: { label: string; text: string; ratio: number }[] = [];
    for (const card of document.querySelectorAll(scope)) {
      const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
      const done = new Set<Element>();
      while (walker.nextNode()) {
        const element = walker.currentNode.parentElement;
        const owner = element?.closest("[data-tool], [data-context], [data-region]");
        const label =
          owner?.getAttribute("data-tool") ??
          owner?.getAttribute("data-context") ??
          owner?.getAttribute("data-region") ??
          "card";
        const text = walker.currentNode.textContent?.trim() ?? "";
        if (element === null || text === "" || done.has(element)) continue;
        done.add(element);
        if (!element.checkVisibility({ visibilityProperty: true })) continue;
        const box = element.getBoundingClientRect();
        if (box.width < 2 || box.height < 2) continue;
        const chain: Element[] = [];
        for (let e: Element | null = element; e !== null; e = e.parentElement) chain.unshift(e);
        // The painted fill: behind the drawer a word recedes by it, its `color` unchanged.
        const fill = getComputedStyle(element).getPropertyValue("-webkit-text-fill-color");
        const fg = seen(chain, 0, base, parse(fill));
        const bg = seen(chain, 0, base, [0, 0, 0, 0]);
        out.push({ label, text, ratio: Math.round(ratio(fg, bg) * 100) / 100 });
      }
    }
    return out;
  }, scope);
}

test.use({ reducedMotion: "reduce" });

for (const viewport of VIEWPORTS) {
  for (const { state, quiet } of STATES) {
    test(`${state}@${viewport.width}: every word of a quiet card reaches 4.5:1, and the card still reads dimmed`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto(`/?state=${state}`);
      // The state is applied once the page has hydrated; get_about is quiet in both.
      await expect(page.locator('.tool[data-tool="get_about"]')).toHaveAttribute("data-s", "quiet");
      await closeDrawer(page);
      const cards = page.locator('.node[data-s="quiet"]');
      expect(await cards.count()).toBeGreaterThanOrEqual(quiet);

      const measured = await measureWords(page, '.node[data-s="quiet"]');
      expect(measured.length).toBeGreaterThanOrEqual(quiet);
      expect(measured.filter((m) => m.ratio < 4.5)).toEqual([]);

      // The background, the border and the `MCP` tag's hairline carry `opacity-quiet` as their
      // alpha, the top highlight its own alpha times `opacity-quiet`, and the card itself is
      // opaque.
      const frames = await cards.evaluateAll((list) => {
        // The alpha of a computed colour: `color(srgb r g b / a)`, `rgba(r, g, b, a)` or opaque.
        const alpha = (value: string): number => {
          const slash = /\/\s*([\d.]+)\)/.exec(value)?.[1];
          if (slash !== undefined) return Number(slash);
          const rgba = /rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)/.exec(value)?.[1];
          return rgba === undefined ? 1 : Number(rgba);
        };
        return list.map((card) => {
          const style = getComputedStyle(card);
          const tag = card.querySelector(".mcp-tag");
          return {
            label: card.getAttribute("data-tool") ?? card.getAttribute("data-context") ?? "gate",
            opacity: Number(style.opacity),
            background: alpha(style.backgroundColor),
            border: alpha(style.borderTopColor),
            tag: tag === null ? null : alpha(getComputedStyle(tag).borderTopColor),
            highlight: style.boxShadow === "none" ? 0 : alpha(style.boxShadow),
          };
        });
      });
      const rest = await page.evaluate(() => {
        const probe = document.createElement("div");
        probe.style.boxShadow = "var(--shadow-inset-top)";
        document.body.append(probe);
        const shadow = getComputedStyle(probe).boxShadow;
        probe.remove();
        return Number(/rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)/.exec(shadow)?.[1] ?? 1);
      });
      expect(frames.filter((frame) => frame.tag !== null).length).toBeGreaterThan(0);
      for (const frame of frames) {
        expect(frame.opacity, frame.label).toBe(1);
        expect(frame.background, `${frame.label} background`).toBe(tokens.value.quiet);
        expect(frame.border, `${frame.label} border`).toBe(tokens.value.quiet);
        if (frame.tag !== null) expect(frame.tag, `${frame.label} tag`).toBe(tokens.value.quiet);
        // Chromium keeps a colour's alpha to 8 bits, so the highlight's is compared to 1/255.
        expect(
          Math.abs(frame.highlight - rest * tokens.value.quiet),
          `${frame.label} highlight`,
        ).toBeLessThanOrEqual(1 / 255);
      }
    });
  }
}

// The board behind the open drawer recedes by its frames, never its words: every background,
// border, highlight and signal fill takes `opacity-behind-drawer` as alpha. A neutral mark drawn in
// `color-text-faint` keeps its contrast like a word. `running` is opened by its toggle, so a run's
// live states are measured too.

const COLUMNS = ".board > :is(.ctx, .mid, .tools)";

const BEHIND = [
  { state: "welcome", open: "preset" },
  { state: "running", open: "toggle" },
  { state: "answer", open: "preset" },
  { state: "trace", open: "preset" },
  { state: "mcp", open: "preset" },
  { state: "colophon", open: "preset" },
] as const;

/** `live`: an open bar of the timeline, the run's live span, which keeps its fill. */
type Paint = { at: string; property: string; rgb: string; alpha: number; live: boolean };

/** The alpha of every colour the columns paint that is not a word's: each element's and pseudo-
 * element's background, its border sides that have a width, and its box-shadow (the highlight). */
function paints(page: Page): Promise<Paint[]> {
  return page.evaluate((columns) => {
    const parse = (value: string): { rgb: string; alpha: number } | null => {
      const srgb = /color\(srgb ([^)]+)\)/.exec(value);
      if (srgb?.[1] !== undefined) {
        const [r = 0, g = 0, b = 0, a = 1] = srgb[1]
          .split(/[\s/]+/)
          .filter(Boolean)
          .map(Number);
        return { rgb: [r, g, b].map((v) => Math.round(v * 255)).join(","), alpha: a };
      }
      const rgb = /rgba?\(([^)]+)\)/.exec(value);
      if (rgb?.[1] === undefined) return null;
      const [r = 0, g = 0, b = 0, a = 1] = rgb[1]
        .split(/[\s,/]+/)
        .filter(Boolean)
        .map(Number);
      return { rgb: [r, g, b].map((v) => Math.round(v)).join(","), alpha: a };
    };
    const out: { at: string; property: string; rgb: string; alpha: number; live: boolean }[] = [];
    let index = 0;
    for (const column of document.querySelectorAll(columns)) {
      for (const element of [column, ...column.querySelectorAll("*")]) {
        index += 1;
        for (const pseudo of [null, "::before", "::after"]) {
          const style = getComputedStyle(element, pseudo);
          if (pseudo !== null && style.content === "none") continue;
          const at = `${index} ${element.tagName.toLowerCase()}.${element.getAttribute("class") ?? ""}${pseudo ?? ""}`;
          const live = element.matches(".seg[data-open]");
          const add = (property: string, value: string) => {
            const colour = parse(value);
            if (colour !== null) out.push({ at, property, ...colour, live });
          };
          add("background-color", style.backgroundColor);
          for (const side of ["top", "right", "bottom", "left"] as const) {
            if (parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0)
              add(`border-${side}-color`, style.getPropertyValue(`border-${side}-color`));
          }
          if (style.boxShadow !== "none") add("box-shadow", style.boxShadow);
        }
      }
    }
    return out;
  }, COLUMNS);
}

/** Waits until the columns have reached the drawer's side: `--behind` transitions over `dim`
 * whenever the drawer opens or closes, and a measurement taken during it would see neither. */
function settled(page: Page): Promise<void> {
  return page.evaluate(async () => {
    const moving = document
      .getAnimations()
      .filter((a) => a instanceof CSSTransition && a.transitionProperty === "--behind");
    await Promise.all(moving.map((a) => a.finished));
  });
}

for (const viewport of VIEWPORTS.filter((v) => v.width >= 768)) {
  for (const { state, open } of BEHIND) {
    test(`${state}@${viewport.width}: behind the open drawer every word reaches 4.5:1, and the frames recede`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto(`/?state=${state}`);
      const drawer = page.locator('[data-region="drawer"]');
      if (open === "toggle") {
        await expect(page.locator('.tool[data-tool="get_about"]')).toHaveAttribute(
          "data-s",
          "quiet",
        );
        await expect(drawer).toHaveAttribute("data-drawer", "closed");
      } else {
        await expect(drawer).toHaveAttribute("data-drawer", "open");
      }
      // The state is applied once the page has hydrated; the drawer is toggled from there.
      if (open === "toggle") await settled(page);
      const front = open === "toggle" ? await paints(page) : null;
      if (open === "toggle") {
        await page.getByRole("button", { name: config.ui.drawer.toggle }).click();
        await expect(drawer).toHaveAttribute("data-drawer", "open");
      }
      await settled(page);

      const measured = await measureWords(page, COLUMNS);
      expect(measured.length).toBeGreaterThan(30);
      expect(measured.filter((m) => m.ratio < 4.5)).toEqual([]);

      const opacities = await page.evaluate(
        (columns) =>
          [...document.querySelectorAll(columns)].map((c) => getComputedStyle(c).opacity),
        COLUMNS,
      );
      expect(opacities).toEqual(["1", "1", "1"]);

      const behind = await paints(page);
      const closedFront =
        front ??
        (await (async () => {
          await page.getByRole("tab", { selected: true }).focus();
          await page.keyboard.press("Escape");
          await expect(drawer).toHaveAttribute("data-drawer", "closed");
          await settled(page);
          return paints(page);
        })());
      expect(behind.map((p) => `${p.at} ${p.property}`)).toEqual(
        closedFront.map((p) => `${p.at} ${p.property}`),
      );
      const faint = await page.evaluate(() => {
        const probe = document.createElement("i");
        probe.style.color = "var(--color-text-faint)";
        document.body.append(probe);
        const value = getComputedStyle(probe).color;
        probe.remove();
        return /\d+, \d+, \d+/.exec(value)?.[0].replaceAll(" ", "") ?? value;
      });
      const wrong: string[] = [];
      let receded = 0;
      for (const [i, paint] of behind.entries()) {
        const before = closedFront[i];
        if (before === undefined || before.alpha === 0) continue;
        // The run's live span keeps its fill behind the drawer.
        if (paint.live) {
          if (paint.rgb !== before.rgb || paint.alpha !== before.alpha)
            wrong.push(`${paint.at} ${paint.property}: a live bar receded`);
          continue;
        }
        // A neutral mark at the floor of readable text stays there, like a word.
        if (paint.rgb === faint && paint.alpha === 1) continue;
        // Chromium keeps a colour's alpha to 8 bits.
        if (Math.abs(paint.alpha - before.alpha * tokens.value["behind-drawer"]) > 1 / 255)
          wrong.push(`${paint.at} ${paint.property}: ${before.alpha} -> ${paint.alpha}`);
        else receded += 1;
      }
      expect(wrong).toEqual([]);
      expect(receded).toBeGreaterThan(20);
    });
  }
}

// The approval pulse dims the awaiting card's frame, never its words. Every word is measured at
// five points of the pulse, the trough included.
test.describe("the approval pulse", () => {
  test.use({ reducedMotion: "no-preference" });

  for (const viewport of VIEWPORTS) {
    for (const side of viewport.width >= 768
      ? (["front", "behind"] as const)
      : (["front"] as const)) {
      test(`awaiting@${viewport.width} ${side}: every word of the awaiting card stays at 4.5:1 through the pulse`, async ({
        page,
      }) => {
        await page.setViewportSize(viewport);
        await page.goto("/?state=answer&fixture=contact-run");
        const card = '.tool[data-s="awaiting"]';
        await expect(page.locator(card)).toHaveCount(1);
        const drawer = page.locator('[data-region="drawer"]');
        if (viewport.width >= 768) {
          // The state opens the drawer by itself, a moment after the card appears.
          await expect(drawer).toHaveAttribute("data-drawer", "open");
          if (side === "front")
            await page.getByRole("button", { name: config.ui.drawer.toggle }).click();
          await expect(drawer).toHaveAttribute(
            "data-drawer",
            side === "behind" ? "open" : "closed",
          );
        }
        await settledAll(page);
        const period = await page.locator(card).evaluate((el) => {
          const pulses = el
            .getAnimations({ subtree: true })
            .filter((a) => a instanceof CSSAnimation && a.animationName.startsWith("await"));
          for (const a of pulses) a.pause();
          Reflect.set(window, "__pulses", pulses);
          return pulses.map((a) => Number(a.effect?.getTiming().duration));
        });
        expect(period.length).toBeGreaterThan(0);
        const frames: { at: number; opacity: string; border: string }[] = [];
        for (const step of [0, 0.25, 0.5, 0.75, 1]) {
          await page.evaluate((fraction) => {
            for (const a of Reflect.get(window, "__pulses") as Animation[])
              a.currentTime = Number(a.effect?.getTiming().duration) * fraction;
          }, step);
          const measured = await measureWords(page, card);
          expect(measured.length).toBeGreaterThan(1);
          expect(
            measured.filter((m) => m.ratio < 4.5),
            `at ${step} of the pulse`,
          ).toEqual([]);
          frames.push({
            at: step,
            ...(await page.locator(card).evaluate((el) => ({
              opacity: getComputedStyle(el).opacity,
              border: getComputedStyle(el).borderTopColor,
            }))),
          });
        }
        // What pulses is the frame: the card stays opaque and its border is not the same at the
        // peak and the trough.
        expect(frames.map((f) => f.opacity)).toEqual(["1", "1", "1", "1", "1"]);
        expect(frames[0]?.border).not.toBe(frames[4]?.border);
      });
    }
  }
});

// An open bar of the timeline keeps its word at 4.5:1 all through the drawer's move, measured at
// eleven points of `dim`. The run is paused where the open bar is wide enough to show its words at
// 820.
test.describe("the timeline's open bar while the drawer moves", () => {
  test.use({ reducedMotion: "no-preference" });

  for (const viewport of VIEWPORTS.filter((v) => v.width >= 768)) {
    for (const way of ["opens", "closes"] as const) {
      test(`running@${viewport.width}: as the drawer ${way}, the open bar's word stays at 4.5:1`, async ({
        page,
      }) => {
        await page.setViewportSize(viewport);
        await page.goto("/?state=running&pause=9");
        await expect(page.locator('.tool[data-tool="get_about"]')).toHaveAttribute(
          "data-s",
          "quiet",
        );
        const bars = page.locator(".seg[data-open]");
        expect(await bars.count()).toBeGreaterThan(0);
        const drawer = page.locator('[data-region="drawer"]');
        const toggle = page.getByRole("button", { name: config.ui.drawer.toggle });
        if (way === "closes") {
          await toggle.click();
          await expect(drawer).toHaveAttribute("data-drawer", "open");
        }
        await settledAll(page);
        await page.evaluate((columns) => {
          const cols = [...document.querySelectorAll(columns)];
          const drawerEl = document.querySelector('[data-region="drawer"]');
          const toggleEl = document.querySelector<HTMLElement>(".dtog");
          if (drawerEl === null || toggleEl === null) throw new Error("no drawer");
          const held = new Promise<Animation[]>((resolve) => {
            const observer = new MutationObserver(() => {
              observer.disconnect();
              const moving = document
                .getAnimations()
                .filter(
                  (a) =>
                    a instanceof CSSTransition &&
                    cols.some((c) =>
                      c.contains((a.effect as KeyframeEffect | null)?.target ?? null),
                    ),
                );
              for (const a of moving) a.pause();
              resolve(moving);
            });
            observer.observe(drawerEl, { attributeFilter: ["data-drawer"] });
          });
          Reflect.set(window, "__held", held);
          toggleEl.click();
        }, COLUMNS);
        expect(
          await page.evaluate(async () => (await Reflect.get(window, "__held")).length),
        ).toBeGreaterThan(0);
        const worst: Measured[] = [];
        for (let step = 0; step <= 10; step += 1) {
          await page.evaluate(
            async ({ fraction, dim }) => {
              for (const a of (await Reflect.get(window, "__held")) as Animation[])
                a.currentTime = Math.min(Number(a.effect?.getTiming().duration), dim * fraction);
            },
            { fraction: step / 10, dim: tokens.duration.dim },
          );
          const measured = await measureWords(page, ".seg[data-open]");
          expect(measured.length).toBeGreaterThan(0);
          worst.push(
            ...measured
              .filter((m) => m.ratio < 4.5)
              .map((m) => ({ ...m, label: `${m.label} at ${step / 10} of dim` })),
          );
        }
        expect(worst).toEqual([]);
      });
    }
  }
});

/** Waits until no transition runs anywhere on the page. */
function settledAll(page: Page): Promise<void> {
  return page.evaluate(async () => {
    for (;;) {
      const running = document.getAnimations().filter((a) => a instanceof CSSTransition);
      if (running.length === 0) return;
      await Promise.all(running.map((a) => a.finished.catch(() => undefined)));
    }
  });
}
