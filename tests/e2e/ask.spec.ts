import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "./helpers/boot-seen";
import { TraceSchema } from "@/lib/schema";
import config from "../sample-site/agent.config";

// Enter in the ask box must not leave the page or drop the text, with or without JavaScript. With
// JavaScript the page posts the question itself, and this build's route refuses it.

for (const javaScriptEnabled of [true, false]) {
  test.describe(`with JavaScript ${javaScriptEnabled ? "on" : "off"}`, () => {
    test.use({ javaScriptEnabled, viewport: { width: 1440, height: 900 } });

    test("Enter in the ask box stays on the page and keeps the text", async ({ page }) => {
      await page.goto("/");
      // A submission that goes anywhere is a navigation request for the main frame. The router's
      // own history.replaceState on hydration is a same-document navigation and makes no request.
      const navigations: string[] = [];
      page.on("request", (request) => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
          navigations.push(request.url());
        }
      });
      const input = page.locator('[data-region="ask"] input');
      await input.fill("Is Robin a fit?");
      await input.press("Enter");
      await page.locator('[data-region="ask"] button[type="submit"]').click();
      // A navigation would have started by now; give it a moment to show itself.
      await page.waitForTimeout(500);
      expect(navigations).toEqual([]);
      expect(new URL(page.url()).pathname).toBe("/");
      await expect(input).toHaveValue("Is Robin a fit?");
    });
  });
}

// The ask box, its chips, the slash commands and the tool cards as controls. In a test build a
// query with a fixture plays it (`QUERY_FIXTURES`); every other featured query plays its recording,
// `traces/<queryId>.json`.

const ask = '[data-region="ask"]';
const board = 'main[data-region="board"]';
const drawerSel = '[data-region="drawer"]';
const verdict = '[data-part="gate-verdict"]';
const commandNames = config.commands.map((command) => `/${command.name}`);
const suggestionIds = config.ui.ask.chips;

// The badge a recorded query shows, read from its trace file.
function recordedBadge(queryId: string): string {
  const trace = TraceSchema.parse(
    JSON.parse(readFileSync(`tests/sample-site/traces/${queryId}.json`, "utf8")),
  );
  return `${config.ui.top.badge} · recorded ${trace.recordedAt}`;
}

// The island has hydrated once React has attached its props to the input: keys typed before that
// reach no handler.
async function hydrated(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const input = document.querySelector('[data-region="ask"] input');
    return input !== null && Object.keys(input).some((key) => key.startsWith("__reactProps"));
  });
}

async function open(page: Page, path = "/"): Promise<void> {
  await page.goto(path);
  await hydrated(page);
}

// The config has live prompts on, so the live-off path is reached with a test build's `?live=off`.
const LIVE_OFF = "/?live=off";

async function shownCommands(page: Page): Promise<string[]> {
  return page
    .locator(`${ask} .chips [data-command]:visible`)
    .evaluateAll((chips) => chips.map((chip) => chip.getAttribute("data-command") ?? ""));
}

const WIDTHS = [
  { width: 1440, height: 900 },
  { width: 820, height: 1180 },
  { width: 390, height: 844 },
];

for (const viewport of WIDTHS) {
  test.describe(`at ${viewport.width}`, () => {
    test.use({ viewport });

    test("a suggestion chip plays its fixture end to end by keyboard", async ({ page }) => {
      await open(page);
      const input = page.locator(`${ask} input`);
      await input.focus();
      // The box, its Ask button, then the first suggestion chip.
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      const chip = page.locator(`${ask} [data-chip-id="${suggestionIds[0]}"]`);
      await expect(chip).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.locator(board)).toHaveAttribute("data-run", "running");
      await expect(page.locator(board)).toHaveAttribute("data-run", "finished", {
        timeout: 30_000,
      });
      await expect(page.locator('[data-part="replay-badge"]')).toContainText("REPLAY");
      // The run's own question, never the box's text.
      await expect(page.locator(`${drawerSel} #panel-answer`)).not.toBeEmpty();
      await expect(chip).toBeFocused();
    });

    test("Space on a tool card plays its query", async ({ page }) => {
      await open(page);
      // get_lab plays `now`, which no fixture covers, so this plays its recording.
      const lab = page.locator('[data-tool="get_lab"]');
      await expect(lab).not.toHaveAttribute("aria-disabled");
      await lab.focus();
      await page.keyboard.press("Space");
      await expect(page.locator(board)).toHaveAttribute("data-run", "finished", {
        timeout: 30_000,
      });
      await expect(page.locator('[data-part="replay-badge"]')).toHaveText(recordedBadge("now"));

      // get_skills plays `tech`, which no fixture covers either.
      await page.locator('[data-tool="get_skills"]').focus();
      await page.keyboard.press("Space");
      await expect(page.locator(board)).toHaveAttribute("data-run", "finished", {
        timeout: 30_000,
      });
      await expect(page.locator('[data-part="replay-badge"]')).toHaveText(recordedBadge("tech"));
    });
  });
}

// A query with no recording is still a run of its own: the board leaves the finished run and shows
// the loader's message. Every featured query has a recording, so the trace route is made to answer
// 404 for one.
test.describe("after a finished run at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("a follow-up chip plays its recording after a finished run", async ({ page }) => {
    await open(page);
    await page.locator(`${ask} [data-chip-id="work"]`).click();
    await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 30_000 });
    const followUp = page.locator(`${drawerSel} #panel-answer [data-chip-id="ai"]`);
    await expect(followUp).toBeVisible();
    await followUp.click();
    await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 30_000 });
    await expect(page.locator('[data-part="replay-badge"]')).toHaveText(recordedBadge("ai"));
  });

  test("a follow-up chip with no recording ends in error with the loader's message", async ({
    page,
  }) => {
    await page.route("**/traces/ai", (route) => route.fulfill({ status: 404 }));
    await open(page);
    await page.locator(`${ask} [data-chip-id="work"]`).click();
    await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 30_000 });
    const followUp = page.locator(`${drawerSel} #panel-answer [data-chip-id="ai"]`);
    await expect(followUp).toBeVisible();
    await followUp.click();

    const message = "trace 'ai' could not be loaded: no recorded run yet";
    await expect(page.locator(board)).toHaveAttribute("data-run", "error");
    await expect(page.locator('[data-part="think"]')).toHaveText(message);
    await expect(page.locator(`${drawerSel} [data-part="drawer-status"]`)).toContainText(message);
    // Focus left the replaced chip for the tab. A failed load has no mode, so the badge reads the
    // bare word.
    await expect(page.locator(drawerSel)).toHaveAttribute("data-drawer", "open");
    const panel = page.locator(`${drawerSel} #panel-answer`);
    await expect(panel.locator(".ans-line")).toBeVisible();
    await expect(panel.locator(".ans-line")).toHaveText(message);
    await expect(panel.locator("h2.ans-t")).toHaveCount(0);
    await expect(panel.locator("[data-card]")).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "Answer" })).toBeFocused();
    await expect(page.locator('[data-part="replay-badge"]')).toHaveText(config.ui.top.badge);
  });
});

test.describe("slash commands at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("/ focuses the box with the slash in it and shows every command chip", async ({ page }) => {
    await open(page);
    await page.locator("body").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("/");
    const input = page.locator(`${ask} input`);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("/");
    expect(await shownCommands(page)).toEqual(commandNames);
    await expect(page.locator(verdict)).toHaveText("command");
    // Typing narrows them by prefix; clearing the slash brings the suggestions back.
    await page.keyboard.type("r");
    expect(await shownCommands(page)).toEqual(["/rules", "/replay"]);
    await input.fill("");
    await expect(page.locator(`${ask} [data-chip-id]`)).toHaveCount(suggestionIds.length);
    await expect(page.locator(`${ask} [data-command]`)).toHaveCount(0);
  });

  test("/ typed in a text field stays there", async ({ page }) => {
    await open(page);
    const input = page.locator(`${ask} input`);
    await input.fill("a");
    await input.press("/");
    await expect(input).toHaveValue("a/");
  });

  test("the gate shows the box while no run is in progress", async ({ page }) => {
    await open(page);
    const question = page.locator('[data-context="question"] [data-part="card-line"]');
    const before = await question.textContent();
    await page.locator(`${ask} input`).fill("what does Robin build");
    await expect(page.locator(verdict)).toHaveText("21 chars");
    await expect(page.locator('[data-region="gate"]')).toHaveAttribute("data-s", "listen");
    expect(await question.textContent()).toBe(before);
  });

  test("/whoami and the unique prefix /wh play the story query", async ({ page }) => {
    await open(page);
    const input = page.locator(`${ask} input`);
    for (const text of ["/whoami", "/WH please"]) {
      await input.fill(text);
      await input.press("Enter");
      await expect(input).toHaveValue("");
      await expect(input).toBeFocused();
      await expect(page.locator(board)).toHaveAttribute("data-run", "finished", {
        timeout: 30_000,
      });
      await expect(page.locator('[data-part="replay-badge"]')).toHaveText(recordedBadge("story"));
    }
  });

  test("/stack opens the Colophon tab and moves focus to it", async ({ page }) => {
    await open(page);
    const input = page.locator(`${ask} input`);
    await input.fill("/stack");
    await input.press("Enter");
    await expect(input).toHaveValue("");
    await expect(page.locator(drawerSel)).toHaveAttribute("data-drawer", "open");
    const tab = page.getByRole("tab", { name: "Colophon" });
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(tab).toBeFocused();
    // The visitor's own open: Esc closes it and focus goes back to the box.
    await page.keyboard.press("Escape");
    await expect(page.locator(drawerSel)).toHaveAttribute("data-drawer", "closed");
    await expect(input).toBeFocused();
  });

  test("/rules opens the Colophon tab with focus on its house rules' heading", async ({ page }) => {
    await open(page);
    const input = page.locator(`${ask} input`);
    await input.fill("/rules");
    await input.press("Enter");
    await expect(page.locator(drawerSel)).toHaveAttribute("data-drawer", "open");
    await expect(page.getByRole("tab", { name: "Colophon" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const rules = page.locator("#panel-colophon #rules");
    await expect(rules).toHaveJSProperty("tagName", "H3");
    await expect(rules).toHaveText(config.ui.colophon.rulesTitle);
    await expect(rules).toBeFocused();
    await expect(rules).toBeInViewport();
  });

  // The anchor must survive the switch of tab.
  test("/rules from another tab ends with focus on the house rules, not on the tab", async ({
    page,
  }) => {
    await open(page);
    await expect(page.locator("#panel-colophon h3#rules")).toHaveCount(1);
    for (const start of ["Answer", "Trace"]) {
      await page.getByRole("tab", { name: start }).click();
      await expect(page.getByRole("tab", { name: start })).toHaveAttribute("aria-selected", "true");
      const input = page.locator(`${ask} input`);
      await input.fill("/rules");
      await input.press("Enter");
      await expect(page.getByRole("tab", { name: "Colophon" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(page.locator("#panel-colophon #rules")).toBeFocused();
    }
  });

  test("/replay clears the box and starts no run", async ({ page }) => {
    await open(page);
    const input = page.locator(`${ask} input`);
    await input.fill("/replay");
    await input.press("Enter");
    await expect(input).toHaveValue("");
    await expect(page.locator(board)).toHaveAttribute("data-run", "idle");
  });

  test("/help shows every command chip with an empty box and keeps focus", async ({ page }) => {
    await open(page);
    const input = page.locator(`${ask} input`);
    await input.fill("/help");
    await input.press("Enter");
    await expect(input).toHaveValue("");
    await expect(input).toBeFocused();
    expect(await shownCommands(page)).toEqual(commandNames);
    // A command chip runs its command: /stack by keyboard.
    await page.locator(`${ask} [data-command="/stack"]`).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("tab", { name: "Colophon" })).toBeFocused();
    await expect(page.locator(`${ask} [data-chip-id]`)).toHaveCount(suggestionIds.length);
  });

  test("an unknown or ambiguous command keeps its text and reads unknown", async ({ page }) => {
    await open(page);
    const input = page.locator(`${ask} input`);
    for (const text of ["/x", "/r"]) {
      await input.fill(text);
      await input.press("Enter");
      await expect(input).toHaveValue(text);
      await expect(page.locator(verdict)).toHaveText("unknown · try /help");
      await expect(page.locator(board)).toHaveAttribute("data-run", "idle");
    }
    // Until the box changes.
    await input.press("u");
    await expect(page.locator(verdict)).toHaveText("command");
  });

  test("a free question with live off starts no run and shows the hint", async ({ page }) => {
    const agentCalls: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/agent")) agentCalls.push(request.url());
    });
    await open(page, LIVE_OFF);
    const input = page.locator(`${ask} input`);
    await input.fill("What does Robin build?");
    await input.press("Enter");
    const hint = page.locator(`${ask} .ask__hint`);
    await expect(hint).toHaveText(config.ui.ask.liveOff);
    const describedBy = await input.getAttribute("aria-describedby");
    expect(describedBy).not.toBeNull();
    expect(await hint.getAttribute("id")).toBe(describedBy);
    await expect(input).toHaveValue("What does Robin build?");
    await page.waitForTimeout(500);
    await expect(page.locator(board)).toHaveAttribute("data-run", "idle");
    expect(agentCalls).toEqual([]);
    await input.press("!");
    await expect(hint).toHaveCount(0);
    await expect(input).not.toHaveAttribute("aria-describedby");
  });

  test("Esc in the box blurs it", async ({ page }) => {
    await open(page);
    const input = page.locator(`${ask} input`);
    await input.focus();
    await page.keyboard.press("Escape");
    await expect(input).not.toBeFocused();
  });

  test("passes axe at rest, with the command chips and with the hint", async ({ page }) => {
    await open(page, LIVE_OFF);
    const check = async (): Promise<void> => {
      const result = await new AxeBuilder({ page }).include(ask).analyze();
      expect(result.violations).toEqual([]);
    };
    await check();
    await page.locator(`${ask} input`).fill("/");
    await check();
    await page.locator(`${ask} input`).fill("a question");
    await page.locator(`${ask} input`).press("Enter");
    await expect(page.locator(`${ask} .ask__hint`)).toBeVisible();
    await check();
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("three suggestion chips show; every command chip shows, without captions", async ({
    page,
  }) => {
    await open(page);
    await expect(page.locator(`${ask} [data-chip-id]:visible`)).toHaveCount(3);
    await page.locator(`${ask} input`).fill("/");
    expect(await shownCommands(page)).toEqual(commandNames);
    for (const caption of await page.locator(`${ask} [data-command] em`).all()) {
      await expect(caption).toBeHidden();
    }
  });

  test("a start chip in the drawer plays its query and focus moves to the tab", async ({
    page,
  }) => {
    await open(page);
    const start = page.locator(`${drawerSel} #panel-answer [data-chip-id="work"]`);
    await start.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(board)).toHaveAttribute("data-run", "running");
    await expect(page.getByRole("tab", { name: "Answer" })).toBeFocused();
    await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 30_000 });
  });
});
