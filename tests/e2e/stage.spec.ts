import { readFileSync } from "node:fs";
import { expect, type Page, test } from "./helpers/boot-seen";
import { displayTimes } from "@/lib/run/display";
import { type Trace, TraceSchema } from "@/lib/schema";

// During a paced replay the timeline's meta line and now line move between two released events and
// never pass the next one's. Every bound is read from the fixture file, never from the page's own
// code.

const FIT = TraceSchema.parse(
  JSON.parse(readFileSync("tests/fixtures/fit-run.json", "utf8")),
) as Trace;
const AT = FIT.events.map((event) => event.atMs);
// Each event's display time, where the now line stands when it is released.
const SHOWN = displayTimes(FIT.events);

const board = 'main[data-region="board"]';

// One frame of the page: the meta line, the now line's fraction (the lanes' `--now` over their
// `--axis`), how many events are released (`ticks`, counted in the Trace tab's list) and the typed
// lines (what is shown, and the whole text the accessible span holds).
type Sample = {
  readonly run: string | null;
  readonly meta: string;
  readonly now: number | null;
  readonly ticks: number;
  readonly think: { readonly shown: string; readonly whole: string } | null;
  readonly answer: { readonly shown: string; readonly whole: string } | null;
};

async function startSampling(page: Page): Promise<void> {
  await page.evaluate(() => {
    const samples: unknown[] = [];
    const typed = (selector: string) => {
      const host = document.querySelector(selector);
      const shown = host?.querySelector('[data-part="typed"]');
      if (host === null || host === undefined || shown === null || shown === undefined) return null;
      return {
        shown: shown.textContent ?? "",
        whole: host.querySelector(".sr-only")?.textContent ?? "",
      };
    };
    const frame = () => {
      const lanes = document.querySelector<HTMLElement>(".run__lanes");
      const now = document.querySelector<HTMLElement>(".run__now");
      const at = (name: string): number => Number(lanes?.style.getPropertyValue(name));
      samples.push({
        run: document.querySelector("main[data-region='board']")?.getAttribute("data-run") ?? null,
        meta: document.querySelector('[data-part="run-meta"]')?.textContent ?? "",
        now: now === null ? null : Math.min(1, at("--now") / at("--axis")),
        ticks: document.querySelectorAll('[data-part="trace-list"] > li').length,
        think: typed('[data-part="think"]'),
        answer: typed('[data-region="drawer"] #panel-answer .ans-line'),
      });
      requestAnimationFrame(frame);
    };
    Object.assign(window, { __stage: samples });
    requestAnimationFrame(frame);
  });
}

async function samplesOf(page: Page): Promise<readonly Sample[]> {
  return page.evaluate(() => (window as unknown as { __stage: Sample[] }).__stage);
}

// The meta line's time in ms, and how far it may be from the exact time: `837 ms` is whole
// milliseconds, `2.4 s` one decimal.
function metaMs(meta: string): { readonly ms: number; readonly slack: number } | null {
  const match = /running · (\d+(?:\.\d+)?) (ms|s)$/.exec(meta);
  if (match === null) return null;
  const value = Number(match[1]);
  return match[2] === "ms" ? { ms: value, slack: 0.5 } : { ms: value * 1000, slack: 50 };
}

async function play(page: Page): Promise<readonly Sample[]> {
  await page.goto("/");
  await page.waitForFunction(() => {
    const input = document.querySelector('[data-region="ask"] input');
    return input !== null && Object.keys(input).some((key) => key.startsWith("__reactProps"));
  });
  await startSampling(page);
  await page.locator('[data-region="ask"] [data-chip-id="work"]').click();
  await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 40_000 });
  // A few frames after the end, for the finished drawing.
  await page.waitForTimeout(200);
  return samplesOf(page);
}

test.describe("a paced replay at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test.setTimeout(90_000);

  test("the meta and now lines move between events and never pass the next event", async ({
    page,
  }) => {
    const samples = (await play(page)).filter((sample) => sample.run === "running");
    expect(samples.length).toBeGreaterThan(60);
    let previous: { readonly ticks: number; readonly ms: number; readonly now: number } | null =
      null;
    for (const sample of samples) {
      if (sample.ticks === 0) continue;
      const last = AT[sample.ticks - 1] ?? 0;
      const next = AT[sample.ticks] ?? last;
      const shown = metaMs(sample.meta);
      expect(shown, sample.meta).not.toBeNull();
      if (shown === null) continue;
      // Never behind the last released event, never past the next one.
      expect(shown.ms + shown.slack, `${sample.meta} after ${sample.ticks}`).toBeGreaterThanOrEqual(
        last,
      );
      expect(shown.ms - shown.slack, `${sample.meta} after ${sample.ticks}`).toBeLessThanOrEqual(
        next,
      );
      // The now line stands at the shown display time. While the axis is at its 1.5 s floor its
      // fraction is that time over 1500; past the floor it stands at 1 / 1.12. While the run plays
      // it only moves forward.
      if (sample.now !== null && sample.now < 1 / 1.12 - 1e-3) {
        const shownMs = sample.now * 1500;
        expect(shownMs, sample.meta).toBeGreaterThanOrEqual((SHOWN[sample.ticks - 1] ?? 0) - 1);
        expect(shownMs, sample.meta).toBeLessThanOrEqual((SHOWN[sample.ticks] ?? shownMs) + 1);
      }
      if (sample.now !== null) {
        expect(sample.now, sample.meta).toBeGreaterThanOrEqual(0);
        expect(sample.now, sample.meta).toBeLessThanOrEqual(1);
        if (previous !== null && shown.ms >= previous.ms) {
          expect(sample.now, `${sample.meta} after ${sample.ticks}`).toBeGreaterThanOrEqual(
            previous.now - 1e-6,
          );
        }
        previous = { ticks: sample.ticks, ms: shown.ms, now: sample.now };
      }
    }
    // Between run-start and gate-result (one event ticked) and between the first step-start and
    // its text (four ticked), the clock moved through several values with no new event.
    for (const ticks of [1, 4]) {
      const metas = new Set(samples.filter((s) => s.ticks === ticks).map((s) => s.meta));
      expect(metas.size, `distinct meta lines with ${ticks} ticked`).toBeGreaterThan(3);
    }
    const nows = new Set(samples.filter((s) => s.ticks === 1).map((s) => s.now));
    expect(nows.size, "distinct now lines before gate-result").toBeGreaterThan(3);
    // After the run the timeline is the recorded one: the total, and no clock.
    await expect(page.locator('[data-part="run-meta"]')).toHaveText(/· 6\.1 s$/);
  });

  test("the think line and the answer line type only the run's own text, then show it whole", async ({
    page,
  }) => {
    const samples = await play(page);
    const thinking = samples.flatMap((sample) => (sample.think === null ? [] : [sample.think]));
    const answering = samples.flatMap((sample) => (sample.answer === null ? [] : [sample.answer]));
    // Typing was seen on both lines: a part shown while the accessible text held the whole.
    expect(thinking.some((line) => line.shown.length < line.whole.length)).toBe(true);
    expect(answering.some((line) => line.shown.length < line.whole.length)).toBe(true);
    for (const line of [...thinking, ...answering]) {
      expect(line.whole.startsWith(line.shown), `${line.shown} | ${line.whole}`).toBe(true);
    }
    // Once typed, a line is plain text again, with no hidden copy.
    await expect(
      page.locator('[data-region="drawer"] #panel-answer .ans-line [data-part="typed"]'),
    ).toHaveCount(0, { timeout: 10_000 });
    const recorded = FIT.events
      .flatMap((event) => (event.type === "text-delta" ? [event.text] : []))
      .join("");
    const line =
      (await page.locator('[data-region="drawer"] #panel-answer .ans-line').textContent()) ?? "";
    expect(line.length).toBeGreaterThan(0);
    // Every word on the line is the model's own (citations aside, which the line drops).
    for (const word of line.split(/\s+/).filter((w) => /^[a-z]{4,}$/i.test(w))) {
      expect(recorded, word).toContain(word);
    }
  });
});

test.describe("under reduced motion at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  test.setTimeout(90_000);

  test("every timing and every text shows at once: no clock, no typing", async ({ page }) => {
    const samples = (await play(page)).filter((sample) => sample.run === "running");
    expect(samples.length).toBeGreaterThan(10);
    for (const sample of samples) {
      expect(sample.think, "a typed think line").toBeNull();
      expect(sample.answer, "a typed answer line").toBeNull();
      if (sample.ticks === 0) continue;
      const shown = metaMs(sample.meta);
      expect(shown, sample.meta).not.toBeNull();
      if (shown === null) continue;
      // The timeline is drawn at the last released event, exactly.
      const last = AT[sample.ticks - 1] ?? 0;
      expect(Math.abs(shown.ms - last), `${sample.meta} after ${sample.ticks}`).toBeLessThanOrEqual(
        shown.slack,
      );
    }
    await expect(page.locator('[data-part="run-meta"]')).toHaveText(/· 6\.1 s$/);
  });
});
