import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "./helpers/boot-seen";
import { e2eOrigin } from "./helpers/origin";
import config from "../sample-site/agent.config";

// The MCP tab. Expected values are read from the config or the `mcp-run` fixture. The registry
// cannot be loaded here, because it reads content through the bundler, so the rows' `exposed` is
// worked out from the config.

const drawerSel = '[data-region="drawer"]';
const board = 'main[data-region="board"]';
const panel = "#panel-mcp";
const region = '[data-part="live-region"]';
const words = config.ui.mcp;

// `pnpm test:e2e` builds with this origin unless the environment names one.
const origin = e2eOrigin(process.env.NEXT_PUBLIC_SITE_ORIGIN);
const snippet = `claude mcp add --transport http ${config.mcp.name} ${new URL(origin).origin}/api/mcp`;

type Fixture = {
  events: readonly {
    type: string;
    tool?: string;
    input?: unknown;
    summary?: string;
    itemCount?: number;
    sourceIds?: readonly string[];
    durationMs?: number;
  }[];
};
const fixture = JSON.parse(readFileSync("tests/fixtures/mcp-run.json", "utf8")) as Fixture;
const call = fixture.events.find((event) => event.type === "tool-call");
const result = fixture.events.find((event) => event.type === "tool-result");

function exposure(tool: (typeof config.tools)[number]): string {
  if (config.features.mcp && tool.status === "built" && tool.mcp === "exposed") {
    return words.exposure.exposed;
  }
  return tool.mcp === "later" ? words.exposure.later : words.exposure.never;
}

async function hydrated(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const button = document.querySelector("#panel-mcp .snip button");
    return button !== null && Object.keys(button).some((key) => key.startsWith("__reactProps"));
  });
}

async function openTab(page: Page): Promise<void> {
  await page.goto("/");
  await hydrated(page);
  await page.getByRole("tab", { name: "MCP" }).click();
  await expect(page.locator(drawerSel)).toHaveAttribute("data-drawer", "open");
  await expect(page.locator(panel)).toBeVisible();
}

test.use({ viewport: { width: 1440, height: 900 } });

test("the tab shows the config's head, the install command and one row per tool", async ({
  page,
}) => {
  await openTab(page);
  await expect(page.locator(`${panel} .ans-k`)).toHaveText(words.kicker);
  await expect(page.locator(`${panel} h2.ans-t`)).toHaveText(words.title);
  await expect(page.locator(`${panel} .snip code`)).toHaveText(snippet);
  const cells = await page.locator(`${panel} .mrows > *`).allTextContents();
  expect(cells).toEqual(config.tools.flatMap((tool) => [tool.name, tool.returns, exposure(tool)]));
  // Contact is never exposed, because only a person can approve a message.
  expect(cells).toContain("draft_contact");
  expect(cells.slice(cells.indexOf("get_lab"), cells.indexOf("get_lab") + 3)).toEqual([
    "get_lab",
    config.tools.find((tool) => tool.name === "get_lab")?.returns,
    words.exposure.exposed,
  ]);
  await expect(page.locator(`${panel} pre#mcp-out`)).toBeHidden();
  const axe = await new AxeBuilder({ page }).include(panel).analyze();
  expect(axe.violations).toEqual([]);
});

test("the exposed rows are the tools the built MCP server lists, and the tab says it is served", async ({
  page,
  request,
}) => {
  const response = await request.post("/api/mcp", {
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    },
    data: { jsonrpc: "2.0", id: 1, method: "tools/list" },
  });
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toBe("no-store");
  const data = (await response.text()).split("\n").find((line) => line.startsWith("data: "));
  const listed = (
    JSON.parse(data?.slice("data: ".length) ?? "{}") as {
      result?: { tools?: readonly { name: string }[] };
    }
  ).result?.tools?.map((tool) => tool.name);

  await openTab(page);
  const cells = await page.locator(`${panel} .mrows > *`).allTextContents();
  const exposedRows = config.tools
    .map((tool, index) => ({ name: tool.name, word: cells[index * 3 + 2] }))
    .filter((row) => row.word === words.exposure.exposed)
    .map((row) => row.name);
  expect(listed).toEqual(exposedRows);
  expect(listed).not.toContain("draft_contact");
});

test("Copy writes the command, says Copied and announces it, then goes back to Copy", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openTab(page);
  const button = page.locator(`${panel} .snip button`);
  await expect(button).toHaveText(words.copy);
  await expect(page.locator(`${region} p`)).toHaveCount(0);
  await button.click();
  await expect(button).toHaveText(words.copied);
  // The page's one live region says it, because a change to the focused button's own name is not a
  // status message a screen reader has to read.
  await expect(page.locator(`${region} p`)).toHaveText([words.copied]);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(snippet);
  await expect(button).toHaveText(words.copy);
  expect(errors).toEqual([]);
});

for (const [name, script] of [
  [
    "refused",
    () => {
      Object.defineProperty(navigator.clipboard, "writeText", {
        value: () => Promise.reject(new DOMException("refused", "NotAllowedError")),
      });
    },
  ],
  [
    "missing",
    () => {
      Object.defineProperty(Navigator.prototype, "clipboard", { get: () => undefined });
    },
  ],
] as const) {
  test(`a ${name} clipboard claims no copy and throws nothing`, async ({ page }) => {
    await page.addInitScript(script);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await openTab(page);
    const button = page.locator(`${panel} .snip button`);
    await button.click();
    // A copy that happened would say so at once; give a failed one the same moment.
    await page.waitForTimeout(300);
    await expect(button).toHaveText(words.copy);
    await expect(page.locator(`${region} p`)).toHaveCount(0);
    // The command stays selectable text, so it can be copied by hand.
    await expect(page.locator(`${panel} .snip code`)).toHaveText(snippet);
    expect(errors).toEqual([]);
  });
}

test("Replay an MCP call, by keyboard, plays mcp-run as a replay and shows the call", async ({
  page,
}) => {
  await openTab(page);
  const replay = page.getByRole("button", { name: words.replay });
  await replay.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 30_000 });
  // The run came over MCP, so only Call was used.
  await expect(page.locator('[data-part="replay-badge"]')).toContainText("REPLAY");
  await expect(page.locator('[data-region="gate"]')).toHaveAttribute("data-s", "quiet");
  await expect(page.locator('[data-step="call"]')).toHaveAttribute("data-s", "done");
  for (const step of ["plan", "read", "answer"]) {
    await expect(page.locator(`[data-step="${step}"]`)).toHaveAttribute("data-s", "idle");
  }
  // The drawer opens on this tab when the run finishes.
  await expect(page.locator(drawerSel)).toHaveAttribute("data-drawer", "open");
  await expect(page.getByRole("tab", { name: "MCP" })).toHaveAttribute("aria-selected", "true");
  const out = page.locator(`${panel} pre#mcp-out`);
  await expect(out).toBeVisible();
  const text = (await out.textContent()) ?? "";
  expect(text).toContain(`${words.request} · ${words.method} ${call?.tool}`);
  expect(text).toContain(JSON.stringify(call?.input, null, 2));
  expect(text).toContain(words.response);
  expect(text).toContain(
    JSON.stringify(
      {
        summary: result?.summary,
        itemCount: result?.itemCount,
        sourceIds: result?.sourceIds,
        durationMs: result?.durationMs,
      },
      null,
      2,
    ),
  );
  // A trace holds no JSON-RPC envelope, so none is printed.
  expect(text).not.toContain("jsonrpc");
  expect(text).not.toMatch(/"id"\s*:/);
  const axe = await new AxeBuilder({ page }).include(panel).analyze();
  expect(axe.violations).toEqual([]);
});

test("a web run hides the recorded call again", async ({ page }) => {
  await openTab(page);
  await page.getByRole("button", { name: words.replay }).click();
  await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 30_000 });
  await expect(page.locator(`${panel} pre#mcp-out`)).toBeVisible();
  const chip = page.locator(`[data-region="ask"] [data-chip-id="${config.ui.ask.chips[0]}"]`);
  await chip.click();
  await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 30_000 });
  await expect(page.locator(`${panel} pre#mcp-out`)).toBeHidden();
});

test.describe("with reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("the replay still finishes on the MCP tab with the call shown", async ({ page }) => {
    await openTab(page);
    await page.getByRole("button", { name: words.replay }).click();
    await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 30_000 });
    await expect(page.getByRole("tab", { name: "MCP" })).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(`${panel} pre#mcp-out`)).toBeVisible();
  });
});

test.describe("with JavaScript off", () => {
  test.use({ javaScriptEnabled: false });

  test("the head, the command and the rows are in the HTML", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator(`${panel} h2.ans-t`)).toHaveText(words.title);
    await expect(page.locator(`${panel} .snip code`)).toHaveText(snippet);
    await expect(page.locator(`${panel} .mrows > *`)).toHaveCount(config.tools.length * 3);
    await expect(page.locator(`${panel} pre#mcp-out`)).toBeHidden();
  });
});
