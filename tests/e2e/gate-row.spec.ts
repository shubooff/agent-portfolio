import type { Page } from "@playwright/test";
import { expect, test } from "./helpers/boot-seen";

// The gate's checks fit their row in every state, whatever the platform rounds a glyph to: a
// character of 11px Geist Mono is 6.6px on macOS and 7px on a Linux runner. A chip is never
// narrower than its mark and its words. The gaps narrow instead, never under `space-2`.

const SPACE_2 = 8;
// A chip's mark: a 6px box inside its hairline border, then 6px to the words.
const MARK = 8 + 6;
// Sub-pixel layout: a box edge may land a fraction of a pixel past another.
const EPSILON = 0.5;

type Chip = {
  check: string;
  pass: string | null;
  left: number;
  right: number;
  textLeft: number;
  textRight: number;
};
type Verdict = {
  text: string;
  // How wide the verdict is drawn, and how wide its text would be whole.
  width: number;
  scrollWidth: number;
  // Where the verdict box ends, and where the text before its ` · ` ends.
  right: number;
  shortRight: number;
};
type Row = {
  left: number;
  right: number;
  clientWidth: number;
  scrollWidth: number;
  chips: Chip[];
  verdict: Verdict;
};

async function measure(page: Page): Promise<Row> {
  return page.locator('[data-region="gate"] ol').evaluate((ol) => {
    const box = ol.getBoundingClientRect();
    const v = ol.parentElement?.querySelector<HTMLElement>('[data-part="gate-verdict"]');
    if (!v) throw new Error("no verdict");
    const textNode = [...v.childNodes].find((node) => node.nodeType === Node.TEXT_NODE);
    if (!textNode?.textContent) throw new Error("no verdict text");
    const cut = textNode.textContent.indexOf(" · ");
    const prefix = document.createRange();
    prefix.setStart(textNode, 0);
    prefix.setEnd(textNode, cut < 0 ? textNode.textContent.length : cut);
    const vBox = v.getBoundingClientRect();
    return {
      left: box.left,
      right: box.right,
      clientWidth: ol.clientWidth,
      scrollWidth: ol.scrollWidth,
      chips: [...ol.querySelectorAll("li")].map((li) => {
        const chip = li.getBoundingClientRect();
        const range = document.createRange();
        // The visible label, not the status a screen reader hears after it.
        range.selectNodeContents(li.firstChild ?? li);
        const text = range.getBoundingClientRect();
        return {
          check: li.dataset.check ?? "",
          pass: li.dataset.pass ?? null,
          left: chip.left,
          right: chip.right,
          textLeft: text.left,
          textRight: text.right,
        };
      }),
      verdict: {
        text: v.textContent ?? "",
        width: v.clientWidth,
        scrollWidth: v.scrollWidth,
        right: vBox.right,
        shortRight: prefix.getBoundingClientRect().right,
      },
    };
  });
}

function isShort(verdict: Verdict): boolean {
  return verdict.scrollWidth > verdict.width + 1;
}

// A verdict drawn short ends exactly where its text before ` · ` ends, while its text stays the
// whole verdict.
function expectShortVerdict(verdict: Verdict): void {
  expect(verdict.text, "a short verdict keeps its whole text").toContain(" · ");
  expect(
    Math.abs(verdict.right - verdict.shortRight),
    "the verdict ends after its short form",
  ).toBeLessThanOrEqual(1);
}

// Every chip as wide as its mark and its words, and never closer to the next than `space-2`.
function expectRigidChips(row: Row): void {
  for (const chip of row.chips) {
    expect(chip.textLeft - chip.left, `${chip.check}'s mark is squeezed`).toBeGreaterThanOrEqual(
      MARK - EPSILON,
    );
    expect(chip.textRight, `${chip.check}'s words run past its chip`).toBeLessThanOrEqual(
      chip.right + EPSILON,
    );
  }
  for (const gap of gaps(row)) {
    expect(gap.width, `the gap before ${gap.check}`).toBeGreaterThanOrEqual(SPACE_2 - EPSILON);
  }
}

function gaps(row: Row): { check: string; width: number }[] {
  return row.chips.slice(1).map((chip, index) => {
    const before = row.chips[index];
    if (before === undefined) throw new Error("no chip before");
    return { check: chip.check, width: chip.left - before.right };
  });
}

function expectInsideRow(row: Row): void {
  expect(row.scrollWidth, "the row scrolls past its box").toBeLessThanOrEqual(row.clientWidth);
  for (const chip of row.chips) {
    expect(chip.left, `${chip.check} starts before the row`).toBeGreaterThanOrEqual(
      row.left - EPSILON,
    );
    expect(chip.right, `${chip.check} ends after the row`).toBeLessThanOrEqual(row.right + EPSILON);
  }
}

for (const width of [1440, 820]) {
  for (const state of ["idle", "running", "answer", "trace", "mcp"]) {
    test(`the gate's checks fit their row in ${state} at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 820 ? 1180 : 900 });
      await page.goto(`/?state=${state}`);
      await page.evaluate(() => document.fonts.ready);
      await expect(page.locator('[data-region="gate"] ol li')).toHaveCount(4);
      const row = await measure(page);
      expectInsideRow(row);
      expectRigidChips(row);
      // There is room for the whole verdict at these widths.
      expect(isShort(row.verdict), `the verdict ${row.verdict.text} is cut`).toBe(false);
    });
  }
}

// A refusal at 820 has no room for the whole verdict, so it shows `refused` alone.
for (const check of ["length", "injection", "on-topic", "personal-data"]) {
  test(`a ${check} refusal at 820 shows the short verdict and fits its row`, async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 1180 });
    await page.goto(`/?state=answer&fixture=gate-${check}-run`);
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator('[data-region="gate"]')).toHaveAttribute("data-s", "refuse");
    const row = await measure(page);
    expect(row.verdict.text).toBe(`refused · ${check}`);
    expect(isShort(row.verdict), "the verdict is whole").toBe(true);
    expectShortVerdict(row.verdict);
    expectInsideRow(row);
    expectRigidChips(row);
  });
}

// The gate's status each state settles on.
function settled(state: string): string {
  if (state.includes("fixture=gate-")) return "refuse";
  if (state === "idle") return "idle";
  if (state === "mcp") return "quiet";
  return "pass";
}

// Widths around the ones where the whole verdict stops fitting, and some between. Where even the short
// verdict leaves no room, the row clips at one end only, never over the failing chip.
const OFF_BOARD = [
  440, 452, 468, 480, 492, 516, 528, 560, 600, 680, 768, 772, 796, 808, 840, 900, 960, 1024, 1048,
  1064, 1100, 1144, 1168, 1280, 1300,
];

for (const state of [
  "idle",
  "running",
  "answer",
  "trace",
  "mcp",
  ...["length", "injection", "on-topic", "personal-data"].map(
    (check) => `answer&fixture=gate-${check}-run`,
  ),
]) {
  test(`the gate's checks clip only where the short verdict leaves no room, in ${state}`, async ({
    page,
  }) => {
    await page.goto(`/?state=${state}`);
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator('[data-region="gate"] ol li')).toHaveCount(4);
    // The run has reached the gate's status the state shows before anything is measured.
    await expect(page.locator('[data-region="gate"]')).toHaveAttribute("data-s", settled(state));
    for (const width of OFF_BOARD) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      const row = await measure(page);
      await test.step(`at ${width}`, () => {
        expectRigidChips(row);
        if (isShort(row.verdict)) expectShortVerdict(row.verdict);
        const chips = row.chips.reduce((sum, chip) => sum + (chip.right - chip.left), 0);
        const room = row.right - row.left - chips - (row.chips.length - 1) * SPACE_2;
        if (room >= -EPSILON) {
          expectInsideRow(row);
          return;
        }
        // No room even at the floor: the verdict is as short as it gets, the gaps are at 8px, and
        // the row clips at one end, keeping the failing chip whole.
        if (row.verdict.text.includes(" · ")) expect(isShort(row.verdict)).toBe(true);
        for (const gap of gaps(row)) {
          expect(
            gap.width,
            `at ${width} the gap before ${gap.check} is above the floor`,
          ).toBeLessThanOrEqual(SPACE_2 + EPSILON);
        }
        const first = row.chips[0];
        const last = row.chips.at(-1);
        if (first === undefined || last === undefined) throw new Error("no chips");
        const clipsStart = first.left < row.left - EPSILON;
        const clipsEnd = last.right > row.right + EPSILON;
        expect(clipsStart && clipsEnd, `at ${width} the row clips at both ends`).toBe(false);
        const failing = row.chips.find((chip) => chip.pass === "false");
        if (failing !== undefined) {
          expect(failing.left, `${failing.check} starts before the row`).toBeGreaterThanOrEqual(
            row.left - EPSILON,
          );
          expect(failing.right, `${failing.check} ends after the row`).toBeLessThanOrEqual(
            row.right + EPSILON,
          );
        }
      });
    }
  });
}

// The verdict must change form in one step at every width the layout can reach, not only at whole
// pixels: Chromium lays boxes out in 1/64 px, and a steep ramp in the CSS leaves a narrow band
// where the verdict is cut mid-word. These tests find each change in whole-pixel steps, then walk
// the pixel before it in 1/64 px steps.
const LAYOUT_UNIT = 1 / 64;

type Sweep = {
  changes: number[];
  forms: string[];
  cut: { width: number; drawn: number; short: number; whole: number }[];
};

for (const state of [
  "answer",
  "mcp",
  ...["length", "injection", "on-topic", "personal-data"].map(
    (check) => `answer&fixture=gate-${check}-run`,
  ),
]) {
  test(`the verdict is whole or short at every sub-pixel gate width, in ${state}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/?state=${state}`);
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator('[data-region="gate"] ol li')).toHaveCount(4);
    await expect(page.locator('[data-region="gate"]')).toHaveAttribute("data-s", settled(state));
    const sweep = await page.locator('[data-region="gate"]').evaluate((gate, step): Sweep => {
      const v = gate.querySelector<HTMLElement>('[data-part="gate-verdict"]');
      if (!v) throw new Error("no verdict");
      const textNode = [...v.childNodes].find((node) => node.nodeType === Node.TEXT_NODE);
      const text = textNode?.textContent;
      if (!textNode || !text) throw new Error("no verdict text");
      const cut = text.indexOf(" · ");
      if (cut < 0) throw new Error(`the verdict ${text} has no short form`);
      const end = (offset: number): number => {
        const range = document.createRange();
        range.setStart(textNode, 0);
        range.setEnd(textNode, offset);
        return range.getBoundingClientRect().right;
      };
      // How wide the verdict is drawn at a gate width, against its two forms, from its left edge
      // (a refusal's icon included in all three).
      const at = (width: number) => {
        gate.style.width = `${width}px`;
        const box = v.getBoundingClientRect();
        const drawn = box.right - box.left;
        const short = end(cut) - box.left;
        const whole = end(text.length) - box.left;
        const form =
          Math.abs(drawn - short) <= 1 ? "short" : Math.abs(drawn - whole) <= 1 ? "whole" : "cut";
        return { width, drawn, short, whole, form };
      };
      const result: Sweep = { changes: [], forms: [], cut: [] };
      const record = (sample: ReturnType<typeof at>): void => {
        if (!result.forms.includes(sample.form)) result.forms.push(sample.form);
        if (sample.form === "cut") result.cut.push(sample);
      };
      // From where the checks are in the layout (a 380px container) to well past every threshold.
      let previous: string | undefined;
      for (let width = 410; width <= 1100; width += 1) {
        const sample = at(width);
        record(sample);
        if (previous !== undefined && sample.form !== previous) result.changes.push(width);
        previous = sample.form;
      }
      for (const change of result.changes) {
        for (let width = change - 1; width <= change; width += step) record(at(width));
      }
      gate.style.width = "";
      return result;
    }, LAYOUT_UNIT);
    expect(sweep.changes.length, "the verdict never changes form").toBeGreaterThan(0);
    expect(sweep.forms).toContain("short");
    expect(sweep.forms).toContain("whole");
    expect(sweep.cut, "the verdict is cut between its forms").toEqual([]);
  });
}
