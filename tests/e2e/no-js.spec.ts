import { expect, test } from "@playwright/test";
import {
  contextCard,
  gateCard,
  loopSteps,
  runStateLabel,
  stepCounter,
  toolCard,
} from "@/lib/run/selectors";
import { initialState } from "@/lib/run/state";
import config from "../sample-site/agent.config";

// With JavaScript disabled, `/` is complete in the HTML. Expected values come from the config and
// the selectors over the initial state. The registry cannot be loaded here, because it reads
// content through the bundler's `import.meta.glob`.

const state = initialState();

const WIDTHS = [
  { width: 1440, height: 900 },
  { width: 820, height: 1180 },
  { width: 390, height: 844 },
] as const;

const REGIONS = [
  "top-bar",
  "board",
  "context",
  "ask",
  "gate",
  "agent",
  "timeline",
  "tools",
  "drawer",
] as const;

for (const viewport of WIDTHS) {
  test.describe(`without JavaScript at ${viewport.width}`, () => {
    test.use({ javaScriptEnabled: false, viewport });

    test("every region is in the HTML with its idle text", async ({ page }) => {
      await page.goto("/");

      for (const region of REGIONS) {
        await expect(page.locator(`[data-region="${region}"]`), region).toHaveCount(1);
      }
      await expect(page.locator('[data-region="board"]')).toHaveAttribute("data-run", "idle");

      const label = runStateLabel(state);
      const runState = page.locator('[data-part="run-state"]');
      await expect(runState).toHaveAttribute("data-s", label.s);
      await expect(runState).toContainText(label.text);
      await expect(page.locator('[data-part="replay-badge"]')).toBeVisible();

      const cards = page.locator("[data-context]");
      await expect(cards).toHaveCount(config.contextCards.length);
      for (const card of config.contextCards) {
        const view = contextCard(state, card.id, config);
        const element = page.locator(`[data-context="${card.id}"]`);
        await expect(element).toHaveAttribute("data-s", view.s);
        await expect(element).toContainText(card.title);
        await expect(element.locator('[data-part="card-line"]')).toHaveText(view.line ?? "");
      }

      const gate = gateCard(state);
      await expect(page.locator('[data-region="gate"]')).toHaveAttribute("data-s", gate.s);
      await expect(page.locator('[data-part="gate-verdict"]')).toHaveText(gate.verdict);
      await expect(page.locator("[data-check]")).toHaveCount(config.gate.checks.length);

      const steps = loopSteps(state);
      for (const step of config.ui.agent.loop) {
        await expect(page.locator(`[data-step="${step.step}"]`)).toHaveAttribute(
          "data-s",
          steps[step.step],
        );
      }
      await expect(page.locator('[data-part="round"]')).toHaveText(stepCounter(state));
      await expect(page.locator('[data-part="think"]')).toHaveText(config.ui.agent.idle);

      await expect(page.locator('[data-region="timeline"]')).toContainText(
        config.ui.timeline.empty,
      );

      await expect(page.locator("[data-tool]")).toHaveCount(config.tools.length);
      for (const tool of config.tools) {
        const element = page.locator(`[data-tool="${tool.name}"]`);
        await expect(element).toHaveAttribute("data-s", toolCard(state, tool.name, config).s);
        await expect(element).toContainText(tool.name);
      }
    });

    test("the drawer shows its four panels, the ask box links to /resume, no boot", async ({
      page,
    }) => {
      await page.goto("/");

      for (const tab of config.ui.drawer.tabs) {
        await expect(page.locator(`#panel-${tab.tab}`), tab.tab).toBeVisible();
      }
      await expect(page.locator('[data-region="drawer"]')).toContainText(config.ui.welcome.title);

      const resume = page.locator('[data-region="ask"] a[href="/resume"]');
      await expect(resume).toBeVisible();
      await expect(resume).toHaveText(config.ui.ask.noScriptLink);

      await expect(page.locator('[data-region="boot"]')).toBeHidden();
    });
  });
}
