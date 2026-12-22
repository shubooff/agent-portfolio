import { test as playwright } from "@playwright/test";
import { withoutFailsafe } from "./helpers/boot-failsafe";
import { expect, type Page, test } from "./helpers/boot-seen";
import { tokens } from "@/lib/motion/tokens";
import { ContextCardIdSchema } from "@/lib/schema";

// The wires, the tickets and the heartbeat. Expected timings come from the motion tokens, and the
// actual ones from the page's own `getAnimations()`.

const board = 'main[data-region="board"]';
const ask = '[data-region="ask"]';
const CONTEXT = ContextCardIdSchema.options;

type Seen = {
  readonly kind: string;
  readonly duration: number;
  readonly delay: number;
  readonly easing: string;
  readonly properties: readonly string[];
  readonly opacity: number | null;
};

// Records every ticket as it is added, with the timing of each animation on it. A ticket is
// animated in the same task that adds it, so the observer, a microtask later, sees its animation.
async function collect(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen: Seen[] = [];
    Object.assign(window, { __tickets: seen });
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          // A ticket, or the dot of a labelled ticket, which travels as an element of its own.
          if (!(node instanceof HTMLElement)) continue;
          const kind =
            node.dataset.part === "ticket"
              ? node.dataset.ticket
              : node.dataset.dot === undefined
                ? undefined
                : `dot-${node.dataset.dot}`;
          if (kind === undefined) continue;
          for (const animation of node.getAnimations()) {
            const effect = animation.effect;
            if (!(effect instanceof KeyframeEffect)) continue;
            const timing = effect.getTiming();
            const frame: ComputedKeyframe | undefined = effect.getKeyframes()[0];
            seen.push({
              kind,
              duration: Number(timing.duration),
              delay: Number(timing.delay),
              easing: String(timing.easing),
              properties: Object.keys(frame ?? {}).filter(
                (key) => !["offset", "computedOffset", "easing", "composite"].includes(key),
              ),
              opacity: frame?.opacity === undefined ? null : Number(frame.opacity),
            });
          }
        }
      }
    }).observe(document, { childList: true, subtree: true });
  });
}

function tickets(page: Page): Promise<Seen[]> {
  return page.evaluate(() => (window as unknown as { __tickets: Seen[] }).__tickets);
}

function counts(seen: readonly Seen[]): Record<string, number> {
  const result: Record<string, number> = {};
  for (const ticket of seen) result[ticket.kind] = (result[ticket.kind] ?? 0) + 1;
  return result;
}

const DURATION: Record<string, number> = {
  question: tokens.duration["ticket-short"],
  context: tokens.duration["ticket-short"],
  call: tokens.duration["ticket-call"],
  result: tokens.duration["ticket-result"],
  answer: tokens.duration["ticket-answer"],
  heartbeat: tokens.duration.heartbeat,
};

async function playFit(page: Page): Promise<void> {
  await page.goto("/");
  await page.locator(`${ask} [data-chip-id="work"]`).click();
  await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 60_000 });
  // The last ticket lands after run-finish: the answer ticket rides the first card.
  await expect(page.locator('.tickets [data-part="ticket"]')).toHaveCount(0);
}

// Each ticket is one animation of `offset-distance`, on its duration token and `easing.packet`.
function expectTokens(seen: readonly Seen[]): void {
  for (const ticket of seen) {
    expect([...ticket.properties].sort(), ticket.kind).toEqual(["offsetDistance", "opacity"]);
    expect(ticket.duration, ticket.kind).toBe(DURATION[ticket.kind.replace(/^dot-/, "")]);
    expect(ticket.easing, ticket.kind).toBe(tokens.easing.packet);
  }
}

test.describe("tickets at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("one ticket per accepted event, each on its tokens", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await collect(page);
    await playFit(page);
    const seen = (await tickets(page)).filter((ticket) => ticket.kind !== "heartbeat");
    // A repeated result, which the reducer drops, is covered by tests/unit/wires.test.ts, because
    // the trace schema refuses one. A labelled ticket's dot travels beside it on the same timing.
    expect(counts(seen)).toEqual({
      question: 1,
      "dot-question": 1,
      context: 7,
      call: 4,
      "dot-call": 4,
      result: 4,
      "dot-result": 4,
      answer: 1,
      "dot-answer": 1,
    });
    expectTokens(seen);
    for (const kind of ["question", "dot-question"]) {
      expect(seen.find((ticket) => ticket.kind === kind)?.delay).toBe(
        tokens.delay["after-gate-scan"],
      );
    }
    expect(
      seen.filter((ticket) => ticket.kind === "context").map((ticket) => ticket.delay),
    ).toEqual(CONTEXT.map((_, index) => index * tokens.duration.stagger));
    // Every wire a ticket travelled keeps its trail.
    const trails = await page.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll<SVGPathElement>(".wires [data-lit]")].map((path) => [
          path.dataset.lit,
          Number(getComputedStyle(path).opacity),
        ]),
      ),
    );
    const lit = [
      "guard",
      ...CONTEXT.map((key) => `ctx-${key}`),
      "tool-get_roles",
      "tool-get_skills",
      "tool-get_projects",
      "answer",
    ];
    expect(Object.keys(trails).sort()).toEqual([...lit].sort());
    for (const opacity of Object.values(trails)) expect(opacity).toBeCloseTo(tokens.value.trail, 5);
  });

  test("a new run clears every trail", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await playFit(page);
    const tools = page.locator('.wires [data-lit^="tool-"]');
    await expect(tools).toHaveCount(3);
    await page.locator(`${ask} [data-chip-id="work"]`).click();
    // The new run's first tool wire lights seconds later, after its gate and context.
    await expect(tools).toHaveCount(0);
  });
});

test.describe("tickets at 820", () => {
  test.use({ viewport: { width: 820, height: 1180 } });

  test("no context tickets on a tablet; the others on their tokens", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await collect(page);
    await playFit(page);
    const seen = await tickets(page);
    expect(counts(seen)).toEqual({
      question: 1,
      "dot-question": 1,
      call: 4,
      "dot-call": 4,
      result: 4,
      "dot-result": 4,
      answer: 1,
      "dot-answer": 1,
    });
    expectTokens(seen);
  });
});

test.describe("tickets at 390", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("no wires and no tickets on a phone", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await collect(page);
    await playFit(page);
    expect(await tickets(page)).toEqual([]);
    await expect(page.locator(".wires path")).toHaveCount(0);
    await expect(page.locator(".wires")).toBeHidden();
  });
});

test.describe("under reduced motion at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the wires are static and there are no tickets and no heartbeat", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await collect(page);
    await page.goto("/");
    await expect(page.locator(".wires [data-wire]")).toHaveCount(CONTEXT.length + 1 + 6 + 1);
    // Longer than one heartbeat interval: none starts.
    await page.waitForTimeout(tokens.duration["heartbeat-interval"] + 300);
    expect(await tickets(page)).toEqual([]);
    await page.locator(`${ask} [data-chip-id="work"]`).click();
    await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 60_000 });
    expect(await tickets(page)).toEqual([]);
    await expect(page.locator(".wires [data-lit]")).toHaveCount(0);
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  });
});

// Whether each drawn path ends on the edges of the cards it joins.
async function endpoints(page: Page): Promise<{ key: string; ok: boolean; detail: string }[]> {
  return page.evaluate(() => {
    const boardEl = document.querySelector<HTMLElement>('main[data-region="board"]');
    if (boardEl === null) return [];
    const origin = boardEl.getBoundingClientRect();
    const rel = (selector: string) => {
      const rect = document.querySelector(selector)?.getBoundingClientRect();
      if (rect === undefined) return null;
      return {
        left: rect.left - origin.left,
        right: rect.right - origin.left,
        top: rect.top - origin.top,
        bottom: rect.bottom - origin.top,
        x: rect.left - origin.left + rect.width / 2,
        y: rect.top - origin.top + rect.height / 2,
      };
    };
    const agent = rel('[data-region="agent"]');
    const near = (a: number, b: number) => Math.abs(a - b) <= 1;
    return [...document.querySelectorAll<SVGPathElement>(".wires [data-wire]")].map((path) => {
      const key = path.dataset.wire ?? "";
      const from = path.getPointAtLength(0);
      const to = path.getPointAtLength(path.getTotalLength());
      let ok = false;
      if (key.startsWith("ctx-")) {
        const card = rel(`[data-region="context"] [data-context="${key.slice(4)}"]`);
        ok =
          card !== null &&
          agent !== null &&
          near(from.x, card.right) &&
          near(from.y, card.y) &&
          near(to.x, agent.left) &&
          to.y >= agent.top &&
          to.y <= agent.bottom;
      } else if (key.startsWith("tool-")) {
        const card = rel(`[data-region="tools"] [data-tool="${key.slice(5)}"]`);
        ok =
          card !== null &&
          agent !== null &&
          near(from.x, agent.right) &&
          from.y >= agent.top &&
          from.y <= agent.bottom &&
          near(to.x, card.left) &&
          near(to.y, card.y);
      } else if (key === "guard") {
        const gate = rel('[data-region="gate"]');
        ok =
          gate !== null &&
          agent !== null &&
          near(from.x, gate.x) &&
          near(from.y, gate.bottom) &&
          near(to.x, agent.x) &&
          near(to.y, agent.top);
      } else if (key === "answer") {
        const timeline = rel('[data-region="timeline"]');
        ok = timeline !== null && near(from.x, timeline.x) && near(from.y, timeline.bottom);
      }
      return { key, ok, detail: `${from.x},${from.y} → ${to.x},${to.y}` };
    });
  });
}

for (const [width, height, wires] of [
  [1440, 900, CONTEXT.length + 1 + 6 + 1],
  [820, 1180, 1 + 6 + 1],
] as const) {
  test.describe(`wires at ${width}`, () => {
    test.use({ viewport: { width, height } });

    test("each wire ends on its cards' edges, and follows them after a resize", async ({
      page,
    }) => {
      await page.goto("/");
      await expect(page.locator(".wires [data-wire]")).toHaveCount(wires);
      await expect.poll(async () => (await endpoints(page)).filter((wire) => !wire.ok)).toEqual([]);
      await page.setViewportSize({ width: width - 120, height: height - 60 });
      await expect.poll(async () => (await endpoints(page)).filter((wire) => !wire.ok)).toEqual([]);
      await expect(page.locator(".wires")).toHaveAttribute("aria-hidden", "true");
      await expect(page.locator(".tickets")).toHaveAttribute("aria-hidden", "true");
    });
  });
}

test.describe("the heartbeat", () => {
  test("runs while idle on a desktop, one dot on a context wire, on its tokens", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await collect(page);
    await page.goto("/");
    await expect
      .poll(async () => (await tickets(page)).filter((ticket) => ticket.kind === "heartbeat"), {
        timeout: tokens.duration["heartbeat-interval"] * 2,
      })
      .not.toEqual([]);
    const [beat] = (await tickets(page)).filter((ticket) => ticket.kind === "heartbeat");
    expect(beat?.duration).toBe(tokens.duration.heartbeat);
    expect(beat?.easing).toBe(tokens.easing.packet);
    expect(beat?.opacity).toBeCloseTo(tokens.value.heartbeat, 5);
  });

  test("does not run on a tablet", async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 1180 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await collect(page);
    await page.goto("/");
    await page.waitForTimeout(tokens.duration["heartbeat-interval"] + 300);
    expect(await tickets(page)).toEqual([]);
  });
});

test.describe("the state route at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("holds the open calls part-way, as the running board draws them", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/?state=running");
    const calls = page.locator('.tickets [data-ticket="call"]');
    await expect(calls).toHaveCount(3);
    await expect(page.locator(".tickets [data-part=ticket]")).toHaveCount(3);
    await expect(calls.locator(".ticket__1")).toHaveText([
      "#1 CALLget_roles",
      "#2 CALLget_skills",
      "#3 CALLget_projects",
    ]);
    await expect(calls.locator(".ticket__2")).toHaveText([
      "{role:solutions architect}",
      "{area:Architecture}",
      "{role:architect}",
    ]);
    const held = await calls.evaluateAll((elements) => {
      const boardEl = document.querySelector('main[data-region="board"]');
      const origin = boardEl?.getBoundingClientRect() ?? new DOMRect();
      return elements.map((element) => {
        const wire = document.querySelector<SVGPathElement>(
          `.wires [data-wire="${element.dataset.wire ?? ""}"]`,
        );
        const rect = element.getBoundingClientRect();
        const states = element.getAnimations().map((animation) => animation.playState);
        if (wire === null) return { states, distance: null, lane: null };
        // The nearest point of the wire to the ticket, as a fraction of its length.
        const length = wire.getTotalLength();
        let best = { at: 0, gap: Number.POSITIVE_INFINITY };
        for (let step = 0; step <= 1000; step += 1) {
          const point = wire.getPointAtLength((length * step) / 1000);
          const gap = Math.hypot(
            point.x - (rect.left - origin.left),
            point.y - (rect.top - origin.top),
          );
          if (gap < best.gap) best = { at: step / 1000, gap };
        }
        return {
          states,
          distance: best.gap < 1 ? best.at : null,
          lane: element
            .querySelector<HTMLElement>(".ticket__label")
            ?.style.getPropertyValue("--lane"),
        };
      });
    });
    expect(held.map((ticket) => ticket.states)).toEqual([["paused"], ["paused"], ["paused"]]);
    expect(held.map((ticket) => ticket.lane)).toEqual(["0", "1", "2"]);
    const distances = held.map((ticket) => ticket.distance ?? Number.NaN);
    [0.72, 0.5, 0.3].forEach((expected, index) => {
      expect(distances[index]).toBeCloseTo(expected, 1);
    });
    // The guard and every context wire keep their trails; nothing else is lit but the open calls.
    const trails = await page.evaluate(() =>
      [...document.querySelectorAll<SVGPathElement>(".wires [data-lit]")].map((path) => [
        path.dataset.lit,
        Number(getComputedStyle(path).opacity),
      ]),
    );
    expect(trails.map(([key]) => key).sort()).toEqual(
      [
        "guard",
        ...CONTEXT.map((key) => `ctx-${key}`),
        "tool-get_roles",
        "tool-get_skills",
        "tool-get_projects",
      ].sort(),
    );
    for (const [key, opacity] of trails) {
      const expected = String(key).startsWith("tool-") ? 1 : tokens.value.trail;
      expect(Number(opacity), String(key)).toBeCloseTo(expected, 5);
    }
  });
});

// The wires draw in once the board has assembled after the boot.
playwright.describe("after the boot at 1440", () => {
  playwright.use({ viewport: { width: 1440, height: 900 } });

  playwright("each wire draws in, one wire-stagger apart, on wire-draw", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.addInitScript(() => {
      const drawn: { duration: number; delay: number; easing: string }[][] = [];
      Object.assign(window, { __drawn: drawn });
      new MutationObserver((records) => {
        const done = records.some(
          (record) =>
            record.oldValue === "assemble" && !document.documentElement.hasAttribute("data-boot"),
        );
        if (!done) return;
        setTimeout(() => {
          drawn.push(
            [...document.querySelectorAll(".wires [data-wire]")].map((path) => {
              const timing = path.getAnimations()[0]?.effect?.getTiming();
              return {
                duration: Number(timing?.duration),
                delay: Number(timing?.delay),
                easing: String(timing?.easing),
              };
            }),
          );
        });
        // The document, not <html>: an init script runs before <html> exists.
      }).observe(document, {
        subtree: true,
        attributes: true,
        attributeFilter: ["data-boot"],
        attributeOldValue: true,
      });
    });
    await withoutFailsafe(page);
    await page.goto("/");
    await expect
      .poll(
        () => page.evaluate(() => (window as unknown as { __drawn: unknown[] }).__drawn.length),
        {
          timeout: 15_000,
        },
      )
      .toBe(1);
    const [drawn] = await page.evaluate(
      () =>
        (window as unknown as { __drawn: { duration: number; delay: number; easing: string }[][] })
          .__drawn,
    );
    expect(drawn).toHaveLength(CONTEXT.length + 1 + 6 + 1);
    expect(drawn).toEqual(
      (drawn ?? []).map((_, index) => ({
        duration: tokens.duration["wire-draw"],
        delay: index * tokens.duration["wire-stagger"],
        easing: tokens.easing.standard,
      })),
    );
  });
});

// The answer ticket lands on the closed drawer, which opens only when the run ends, so the ticket
// is never under it. Every frame of the run is sampled.
for (const [width, height] of [
  [1440, 900],
  [820, 1180],
] as const) {
  test.describe(`the answer ticket at ${width}`, () => {
    test.use({ viewport: { width, height } });

    test("flies to the closed drawer, which opens at the run's end", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.addInitScript(() => {
        const frames = { ticket: 0, ticketUnderOpenDrawer: 0, openWhileRunning: 0 };
        Object.assign(window, { __answerFrames: frames });
        const frame = (): void => {
          const ticket = document.querySelector('.tickets [data-ticket="answer"]');
          const drawer = document.querySelector<HTMLElement>('[data-region="drawer"]');
          if (ticket !== null) {
            frames.ticket += 1;
            if (drawer?.dataset.drawer === "open") frames.ticketUnderOpenDrawer += 1;
          }
          const run = document.querySelector("main[data-region='board']")?.getAttribute("data-run");
          if (run === "running" && drawer?.dataset.drawer === "open") frames.openWhileRunning += 1;
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
      await playFit(page);
      const frames = await page.evaluate(
        () =>
          (
            window as unknown as {
              __answerFrames: {
                ticket: number;
                ticketUnderOpenDrawer: number;
                openWhileRunning: number;
              };
            }
          ).__answerFrames,
      );
      expect(frames.ticket).toBeGreaterThan(0);
      expect(frames.ticketUnderOpenDrawer).toBe(0);
      expect(frames.openWhileRunning).toBe(0);
      await expect(page.locator('[data-region="drawer"]')).toHaveAttribute("data-drawer", "open");
    });
  });
}

// A run-error ends every ticket and fades out every lit wire and trail. No fixture fails mid-run,
// so this one is served cut after its first call, with a run-error added.
test.describe("a run-error mid-run at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("fades every lit wire and trail out", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.route("**/e2e/fixtures/fit-run", async (route) => {
      const response = await route.fetch();
      const trace = (await response.json()) as { events: { seq: number; atMs: number }[] };
      const cut = trace.events.slice(0, 6);
      const last = cut.at(-1);
      const error = {
        type: "run-error",
        seq: cut.length,
        atMs: (last?.atMs ?? 0) + 200,
        message: "the model stopped answering",
      };
      await route.fulfill({ response, json: { ...trace, events: [...cut, error] } });
    });
    await page.goto("/");
    await page.locator(`${ask} [data-chip-id="work"]`).click();
    // The call's wire lights before the error lands, with the guard's and the context wires' trails.
    await expect(page.locator('.wires [data-lit="tool-get_roles"]')).toHaveCount(1, {
      timeout: 20_000,
    });
    await expect(page.locator(board)).toHaveAttribute("data-run", "error", { timeout: 30_000 });
    await expect(page.locator(".wires [data-lit]")).toHaveCount(0);
    await expect(page.locator(".tickets [data-part=ticket]")).toHaveCount(0);
  });

  test("opens the drawer on Answer at the run-error, closed while the run played", async ({
    page,
  }) => {
    await page.route("**/e2e/fixtures/fit-run", async (route) => {
      const response = await route.fetch();
      const trace = (await response.json()) as {
        events: { type: string; seq: number; atMs: number }[];
      };
      const cut = trace.events.slice(0, trace.events.findIndex((e) => e.type === "block") + 1);
      const last = cut.at(-1);
      const error = {
        type: "run-error",
        seq: cut.length,
        atMs: (last?.atMs ?? 0) + 200,
        message: "the model stopped answering",
      };
      await route.fulfill({ response, json: { ...trace, events: [...cut, error] } });
    });
    await page.goto("/");
    await page.locator(`${ask} [data-chip-id="work"]`).click();
    await expect(page.locator(board)).toHaveAttribute("data-run", "running", { timeout: 20_000 });
    await expect(page.locator('[data-region="drawer"]')).toHaveAttribute("data-drawer", "closed");
    await expect(page.locator(board)).toHaveAttribute("data-run", "error", { timeout: 30_000 });
    await expect(page.locator('[data-region="drawer"]')).toHaveAttribute("data-drawer", "open");
    await expect(page.getByRole("tab", { name: "Answer" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.locator("#panel-answer .ans-line")).toHaveText("the model stopped answering");
  });
});

// The state route holds its own fixture's tickets still; a run started afterwards flies its tickets
// as on `/`.
test.describe("a run after the state route at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("flies every ticket", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await collect(page);
    await page.goto("/?state=idle");
    await page.locator(`${ask} [data-chip-id="work"]`).click();
    await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 60_000 });
    await expect(page.locator('.tickets [data-part="ticket"]')).toHaveCount(0);
    const seen = (await tickets(page)).filter((ticket) => ticket.kind !== "heartbeat");
    expect(counts(seen)).toEqual({
      question: 1,
      "dot-question": 1,
      context: 7,
      call: 4,
      "dot-call": 4,
      result: 4,
      "dot-result": 4,
      answer: 1,
      "dot-answer": 1,
    });
  });
});

// A card going quiet fades its frame and every word over `dim`. On its first call it fades back
// over `dim`, while its border takes the live accent over `status`. The transitions are read the
// moment `data-s` changes, and one word's colour is sampled part-way.

type QuietSeen = {
  readonly to: string;
  readonly transitions: readonly { part: string; property: string; duration: number }[];
  readonly words: readonly string[];
  readonly mid: readonly { part: string; colour: string }[];
};

// The card's parts by name: the card, its name, title and caption, and the `MCP` tag.
const QUIET_PARTS: Record<string, string> = {
  name: "code",
  title: "b",
  caption: ".tool__line",
  tag: ".mcp-tag",
};

async function watchQuiet(page: Page, tool: string, midMs: number): Promise<void> {
  await page.addInitScript(
    ({ tool, parts, midMs }) => {
      const seen: QuietSeen[] = [];
      Object.assign(window, { __quiet: seen });
      new MutationObserver((records) => {
        for (const record of records) {
          const card = record.target;
          if (!(card instanceof HTMLElement) || card.dataset.tool !== tool) continue;
          const to = card.dataset.s ?? "";
          if ((record.oldValue === "quiet") === (to === "quiet")) continue;
          const named: [string, Element][] = [["card", card]];
          for (const [part, selector] of Object.entries(parts)) {
            const element = card.querySelector(selector);
            if (element !== null) named.push([part, element]);
          }
          const transitions = named.flatMap(([part, element]) =>
            element
              .getAnimations()
              .filter((animation): animation is CSSTransition => animation instanceof CSSTransition)
              .map((animation) => ({
                part,
                property: animation.transitionProperty,
                duration: Number(animation.effect?.getTiming().duration),
              })),
          );
          const entry = {
            to,
            transitions,
            words: named.map(([part]) => part).filter((part) => part !== "card"),
            mid: [] as { part: string; colour: string }[],
          };
          seen.push(entry);
          setTimeout(() => {
            for (const [part, element] of named) {
              if (part !== "card")
                entry.mid.push({ part, colour: getComputedStyle(element).color });
            }
          }, midMs);
        }
      }).observe(document, {
        subtree: true,
        attributes: true,
        attributeFilter: ["data-s"],
        attributeOldValue: true,
      });
    },
    { tool, parts: QUIET_PARTS, midMs },
  );
}

function quietSeen(page: Page): Promise<QuietSeen[]> {
  return page.evaluate(() => (window as unknown as { __quiet: QuietSeen[] }).__quiet);
}

// A transition of `border-color` is four, one per side; the top one stands for them.
function durationOf(seen: QuietSeen, part: string, property: string): number | undefined {
  const longhand = property === "border-color" ? "border-top-color" : property;
  return seen.transitions.find((t) => t.part === part && t.property === longhand)?.duration;
}

test.describe("the quiet fade at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("a card going quiet fades its frame and every word over dim; no word jumps", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    // get_about is never called by fit-run, so it goes quiet on run-start and stays quiet.
    await watchQuiet(page, "get_about", tokens.duration.dim / 4);
    await page.goto("/");
    const faint = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "var(--color-text-faint)";
      document.body.append(probe);
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return colour;
    });
    // The words whose colour at rest is not text-faint are the ones that must fade (the tag is
    // text-faint in every state, so it has nothing to fade).
    const card = page.locator('.tool[data-tool="get_about"]');
    const moving: string[] = [];
    for (const [part, selector] of Object.entries(QUIET_PARTS)) {
      const colour = await card.locator(selector).evaluate((el) => getComputedStyle(el).color);
      if (colour !== faint) moving.push(part);
    }
    expect(moving.sort()).toEqual(["caption", "name", "title"]);
    await page.locator(`${ask} [data-chip-id="work"]`).click();
    await expect(card).toHaveAttribute("data-s", "quiet");
    await expect.poll(async () => (await quietSeen(page))[0]?.mid.length ?? 0).toBeGreaterThan(0);
    const [quiet] = await quietSeen(page);
    if (quiet === undefined) throw new Error("get_about never went quiet");
    expect(quiet.to).toBe("quiet");
    expect([...quiet.words].sort()).toEqual(Object.keys(QUIET_PARTS).sort());
    // A quarter of the way in, each word is still on its way to text-faint.
    for (const part of moving) {
      expect(durationOf(quiet, part, "color"), `${part} color`).toBe(tokens.duration.dim);
    }
    const mid = quiet.mid.filter((m) => moving.includes(m.part));
    expect(mid.map((m) => m.part).sort()).toEqual(moving);
    for (const { part, colour } of mid) expect(colour, part).not.toBe(faint);
    for (const property of ["background-color", "border-color", "color"]) {
      expect(durationOf(quiet, "card", property), `card ${property}`).toBe(tokens.duration.dim);
    }
    // The MCP tag's hairline recedes with the frame.
    expect(durationOf(quiet, "tag", "border-color")).toBe(tokens.duration.dim);
  });

  test("a card leaving quiet on its first call fades back over dim; its live border over status", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    // get_projects goes quiet on run-start and leaves quiet on its first call.
    await watchQuiet(page, "get_projects", tokens.duration.dim / 4);
    await page.goto("/");
    await page.locator(`${ask} [data-chip-id="work"]`).click();
    await expect
      .poll(async () => (await quietSeen(page)).filter((s) => s.mid.length > 0).length, {
        timeout: 30_000,
      })
      .toBeGreaterThanOrEqual(2);
    const left = (await quietSeen(page))[1];
    if (left === undefined) throw new Error("get_projects never left quiet");
    expect(left.to).toBe("active");
    // The tag is text-faint in every state, so only its hairline fades.
    const words = left.transitions.filter((t) => t.part !== "card");
    expect([...new Set(words.map((t) => t.part))].sort()).toEqual([
      "caption",
      "name",
      "tag",
      "title",
    ]);
    expect(words.filter((t) => t.part === "tag").map((t) => t.property)).not.toContain("color");
    for (const word of words) {
      expect(word.duration, `${word.part} ${word.property}`).toBe(tokens.duration.dim);
    }
    // The border is the live change to the active accent, so it runs over status.
    expect(durationOf(left, "card", "background-color")).toBe(tokens.duration.dim);
    expect(durationOf(left, "card", "color")).toBe(tokens.duration.dim);
    expect(durationOf(left, "card", "border-color")).toBe(tokens.duration.status);
  });
});
