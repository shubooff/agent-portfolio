import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "./helpers/boot-seen";
import config from "../sample-site/agent.config";
import { tokens } from "../../src/lib/motion/tokens";
import { type AgentEvent, type DraftIntent, TraceSchema } from "@/lib/schema";

// The contact run's draft card, by keyboard, to every outcome. Every request to `/api/contact` and
// `/api/agent` is recorded, so a test can say that nothing was sent.

const words = config.ui.contact;
const board = 'main[data-region="board"]';
const drawer = '[data-region="drawer"]';
const card = `${drawer} #panel-answer [data-card="draft"]`;
const label = '[data-part="run-state"]';
const contactChip = '[data-region="ask"] [data-chip-id="contact"]';

const FORM = {
  name: "Ada Reviewer",
  email: "ada@example.com",
  message: "We are hiring a principal architect for our platform.",
};

type Sent = {
  readonly url: string;
  readonly body: string | null;
  // The BotID challenge the wrapped fetch attached, or null when it attached none.
  readonly human: string | null;
};

const STUB_CHALLENGE = { b: 1, v: "e2e", e: "", d: 0 };

// BotID's client wraps `fetch` in a production build and first loads a challenge script that only
// Vercel's edge serves; without it the wrapped fetch rejects. This serves a stand-in in the
// protocol of botid 1.5.14 (`window.V_C.push`). The challenge arriving as the `x-is-human` header
// proves that the build registered the route.
async function stubBotIdChallenge(page: Page): Promise<void> {
  await page.route(/\/a-4-a\/c\.js(\?|$)/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/javascript",
      body: `window.V_C.push(${JSON.stringify(STUB_CHALLENGE)});`,
    }),
  );
}

// Opens the page with BotID's challenge stubbed, records every request to the two API routes, and
// plays the contact run from its chip by keyboard. Resolves once the run has finished awaiting
// approval.
async function contactRun(page: Page): Promise<Sent[]> {
  const sent: Sent[] = [];
  await stubBotIdChallenge(page);
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname === "/api/contact" || pathname === "/api/agent") {
      sent.push({
        url: pathname,
        body: request.postData(),
        human: request.headers()["x-is-human"] ?? null,
      });
    }
  });
  await page.goto("/");
  await page.waitForFunction(() => {
    const chip = document.querySelector('[data-region="ask"] [data-chip-id="contact"]');
    return chip !== null && Object.keys(chip).some((key) => key.startsWith("__reactProps"));
  });
  await page.locator(contactChip).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(board)).toHaveAttribute("data-run", "awaiting-approval", {
    timeout: 30_000,
  });
  return sent;
}

function field(page: Page, name: keyof typeof FORM) {
  return page.locator(`${card} [name="${name}"]`);
}

// Types the visitor's form from the first field, by keyboard, and Tabs past the message.
async function typeForm(page: Page): Promise<void> {
  await expect(field(page, "name")).toBeFocused();
  await page.keyboard.type(FORM.name);
  await page.keyboard.press("Tab");
  await page.keyboard.type(FORM.email);
  await page.keyboard.press("Tab");
  await page.keyboard.type(FORM.message);
  await page.keyboard.press("Tab");
}

const EMPTY: Record<keyof typeof FORM, string> = { name: "", email: "", message: "" };
const workChip = '[data-region="ask"] [data-chip-id="work"]';

async function expectForm(page: Page, values: Record<keyof typeof FORM, string>): Promise<void> {
  for (const name of ["name", "email", "message"] as const) {
    await expect(field(page, name)).toHaveValue(values[name]);
  }
}

// From Approve and send, focused on a valid form: Tab to Deny, deny, then Start again by keyboard,
// which replays the contact query.
async function denyAndStartAgain(page: Page): Promise<void> {
  await expect(page.getByRole("button", { name: words.approve })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: words.deny })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator(card)).toHaveAttribute("data-approval", "denied");
  await expect(page.getByRole("button", { name: words.again })).toBeFocused();
  await page.keyboard.press("Enter");
}

// A chip of the ask region, by keyboard.
async function startChip(page: Page, chip: string): Promise<void> {
  await page.locator(chip).focus();
  await page.keyboard.press("Enter");
}

async function intercept(page: Page, status: number, body: object): Promise<void> {
  await page.route("**/api/contact", (route) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }),
  );
}

test.describe("the contact draft", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("opens on Answer with focus on the first empty field; an invalid form shows its errors and sends nothing", async ({
    page,
  }) => {
    const sent = await contactRun(page);
    await expect(page.locator(drawer)).toHaveAttribute("data-drawer", "open");
    await expect(page.locator(`${drawer} [role="tab"][aria-selected="true"]`)).toHaveAttribute(
      "id",
      /answer/,
    );
    await expect(page.locator(`${drawer} #panel-answer .ans-k`)).toHaveText(words.kicker);
    await expect(page.locator(card)).toHaveAttribute("data-approval", "pending");
    await expect(page.locator(label)).toHaveText("awaiting approval");
    await expect(page.locator('[data-tool="draft_contact"]')).toHaveAttribute("data-s", "awaiting");
    await expect(field(page, "name")).toBeFocused();
    const approve = page.getByRole("button", { name: words.approve });
    // Submitting the empty form, with Enter from a field, shows every error and stays on the first.
    await page.keyboard.press("Enter");
    for (const name of ["name", "email", "message"] as const) {
      await expect(field(page, name)).toHaveAttribute("aria-invalid", "true");
    }
    await expect(field(page, "name")).toBeFocused();
    await expect(page.locator(card)).toHaveAttribute("data-approval", "pending");
    expect(sent).toEqual([]);

    await page.keyboard.type(FORM.name);
    await page.keyboard.press("Tab");
    await page.keyboard.type("ada@");
    const email = field(page, "email");
    await expect(email).toHaveAttribute("aria-invalid", "true");
    const errorId = await email.getAttribute("aria-describedby");
    await expect(page.locator(`#${errorId}`)).toHaveText(words.errors.email);
    await page.keyboard.type("example.com");
    await expect(email).toHaveAttribute("aria-invalid", "false");
    await page.keyboard.press("Tab");
    await page.keyboard.type(FORM.message);
    await page.keyboard.press("Tab");
    await expect(approve).toBeFocused();
    expect(sent).toEqual([]);
  });

  test("Esc while the approval is pending changes nothing and sends nothing", async ({ page }) => {
    const sent = await contactRun(page);
    // From a field, and from Deny, which is no text field.
    await page.keyboard.press("Escape");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    const deny = page.getByRole("button", { name: words.deny });
    await expect(deny).toBeFocused();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(tokens.duration.drawer);
    await expect(page.locator(drawer)).toHaveAttribute("data-drawer", "open");
    await expect(page.locator(board)).toHaveAttribute("data-run", "awaiting-approval");
    await expect(page.locator(card)).toHaveAttribute("data-approval", "pending");
    await expect(deny).toBeFocused();
    expect(sent).toEqual([]);
  });

  test("approve with a 200: sending, then Sent with the server's message after the ticket", async ({
    page,
  }) => {
    const message = "Sent. He will reply by email.";
    await intercept(page, 200, { state: "sent", message });
    const sent = await contactRun(page);
    await typeForm(page);
    const approve = page.getByRole("button", { name: words.approve });
    await expect(approve).toBeFocused();
    const pressedAt = Date.now();
    await page.keyboard.press("Enter");
    await expect(page.locator(card)).toHaveAttribute("data-approval", "sending");
    await expect(page.locator('[data-tool="draft_contact"]')).toHaveAttribute("data-s", "sending");
    await expect(approve).toBeDisabled();
    await expect(page.locator(card)).toHaveAttribute("data-approval", "sent");
    // The answer is held until the call ticket, which flies after the status change, has landed.
    expect(Date.now() - pressedAt).toBeGreaterThanOrEqual(
      tokens.duration.status + tokens.duration["ticket-call"] - 100,
    );
    await expect(page.locator(board)).toHaveAttribute("data-run", "finished");
    await expect(page.locator(`${card} .dnote`)).toHaveText(`${words.sent} ${message}`);
    await expect(page.locator(`${card} .dnote`)).toBeFocused();
    await expect(page.locator(label)).toHaveText("answered");
    await expect(page.getByRole("button", { name: words.again })).toHaveCount(0);
    expect(sent.map((request) => request.url)).toEqual(["/api/contact"]);
    expect(JSON.parse(sent[0]?.body ?? "null")).toEqual({ ...FORM, intent: "question" });
    // The build registered the route with BotID: the wrapped fetch attached the challenge.
    expect(JSON.parse(sent[0]?.human ?? "null")).toEqual(STUB_CHALLENGE);
  });

  test("approve with a 502: Not sent with the message; Start again keeps the text", async ({
    page,
  }) => {
    const message = "The mail service is down. Nothing was sent.";
    await intercept(page, 502, { state: "refused", message });
    const sent = await contactRun(page);
    await typeForm(page);
    await page.keyboard.press("Enter");
    await expect(page.locator(card)).toHaveAttribute("data-approval", "failed");
    await expect(page.locator(board)).toHaveAttribute("data-run", "finished");
    await expect(page.locator(`${card} .dnote`)).toHaveText(`${words.notSent} ${message}`);
    // The way through when the form is not.
    await expect(page.locator(`${card} a[href^="mailto:"]`)).toBeVisible();
    await expect(page.locator(label)).toHaveText("not sent");
    await expect(page.locator(label)).toHaveAttribute("data-s", "error");
    await expect(page.locator('[data-tool="draft_contact"]')).toHaveAttribute("data-s", "error");
    for (const name of ["name", "email", "message"] as const) {
      await expect(field(page, name)).toHaveValue(FORM[name]);
    }
    const again = page.getByRole("button", { name: words.again });
    await expect(again).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator(board)).toHaveAttribute("data-run", "running");
    await expect(page.locator(board)).toHaveAttribute("data-run", "awaiting-approval", {
      timeout: 30_000,
    });
    await expect(page.locator(card)).toHaveAttribute("data-approval", "pending");
    for (const name of ["name", "email", "message"] as const) {
      await expect(field(page, name)).toHaveValue(FORM[name]);
    }
    // The carried form is valid, so focus goes straight to Approve and send.
    await expect(page.getByRole("button", { name: words.approve })).toBeFocused();
    expect(sent.map((request) => request.url)).toEqual(["/api/contact"]);
  });

  test("deny: no request, Not sent, the run done and never awaiting approval", async ({ page }) => {
    const sent = await contactRun(page);
    await typeForm(page);
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: words.deny })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator(card)).toHaveAttribute("data-approval", "denied");
    await expect(page.locator(board)).toHaveAttribute("data-run", "finished");
    await expect(page.locator(`${card} .dnote`)).toHaveText(`${words.notSent} ${words.denied}`);
    await expect(page.locator(label)).toHaveText("not sent");
    await expect(page.locator(label)).toHaveAttribute("data-s", "done");
    await expect(page.locator('[data-tool="draft_contact"]')).toHaveAttribute("data-s", "denied");
    for (const name of ["name", "email", "message"] as const) {
      await expect(field(page, name)).toHaveValue(FORM[name]);
      await expect(field(page, name)).toHaveAttribute("readonly", "");
    }
    await expect(page.getByRole("button", { name: words.again })).toBeFocused();
    // Done: Esc now closes the drawer as it does after any run.
    await page.keyboard.press("Escape");
    await expect(page.locator(drawer)).toHaveAttribute("data-drawer", "closed");
    expect(sent).toEqual([]);
  });

  // The carried form belongs to the replay it was made for. If another run starts first, or that
  // replay fails to load, the next contact run opens with the agent's own draft.
  test("Start again's carry fills its own replay's draft, and no later one", async ({ page }) => {
    // Three contact runs and work's (`fit-run`), each paced as a visitor sees it.
    test.setTimeout(120_000);
    const sent = await contactRun(page);
    await typeForm(page);
    await denyAndStartAgain(page);
    await expect(page.locator(board)).toHaveAttribute("data-run", "awaiting-approval", {
      timeout: 30_000,
    });
    await expectForm(page, FORM);
    await expect(page.getByRole("button", { name: words.approve })).toBeFocused();

    // Again, and this time another chip starts before the replay reaches its draft.
    await denyAndStartAgain(page);
    await startChip(page, workChip);
    // The denied run stays on the board until work's trace has loaded and its run starts.
    await expect(page.locator(board)).toHaveAttribute("data-run", "running");
    await expect(page.locator(label)).toHaveText("answered", { timeout: 30_000 });
    await expect(page.locator(board)).toHaveAttribute("data-run", "finished");
    await startChip(page, contactChip);
    await expect(page.locator(board)).toHaveAttribute("data-run", "awaiting-approval", {
      timeout: 30_000,
    });
    await expectForm(page, EMPTY);
    await expect(field(page, "name")).toBeFocused();
    expect(sent).toEqual([]);
  });

  // The contact run is built into the page, so it loads nothing.
  test("the contact chip plays the scripted run: no fixture fetched, the badge says scripted", async ({
    page,
  }) => {
    const fetched: string[] = [];
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith("/e2e/fixtures/")) fetched.push(pathname);
    });
    await contactRun(page);
    await expect(page.locator('[data-part="replay-badge"]')).toHaveText(
      `${config.ui.top.badge} · scripted`,
    );
    expect(fetched).toEqual([]);
  });

  // Not intercepted: the request reaches this build's own route. BotID cannot check a request
  // outside Vercel, so the route fails closed with a 503 before it reads the body.
  test("approve against the build's own route: the bot check cannot run here, so Not sent", async ({
    page,
  }) => {
    const sent = await contactRun(page);
    await typeForm(page);
    const answered = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/contact",
    );
    await page.keyboard.press("Enter");
    const response = await answered;
    expect(response.status()).toBe(503);
    expect(response.headers()["cache-control"]).toBe("no-store");
    expect(response.headers()["x-content-type-options"]).toBe("nosniff");
    const message = "The bot check could not run, so nothing was sent.";
    expect(await response.json()).toEqual({ state: "refused", message });
    await expect(page.locator(card)).toHaveAttribute("data-approval", "failed");
    await expect(page.locator(`${card} .dnote`)).toHaveText(`${words.notSent} ${message}`);
    await expect(page.locator(board)).toHaveAttribute("data-run", "finished");
    expect(sent.map((request) => request.url)).toEqual(["/api/contact"]);
  });

  test("the pending card passes axe once it has landed", async ({ page }) => {
    await contactRun(page);
    // axe reads colours as drawn, so it runs once the card has landed.
    await page.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
          .map((animation) => animation.finished),
      ),
    );
    const axe = await new AxeBuilder({ page }).include(card).analyze();
    expect(axe.violations).toEqual([]);
  });
});

test.describe("the contact draft on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  // A phone shows three suggestion chips and not the contact one, so the contact query is reached
  // as a follow-up of `work`.
  test("from work's follow-up chip, focus lands on the first field, and deny ends the run", async ({
    page,
  }) => {
    const sent: string[] = [];
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (pathname === "/api/contact" || pathname === "/api/agent") sent.push(pathname);
    });
    await page.goto("/");
    const start = page.locator(`${drawer} #panel-answer [data-chip-id="work"]`);
    await page.waitForFunction(() => {
      const chip = document.querySelector('[data-region="drawer"] [data-chip-id="work"]');
      return chip !== null && Object.keys(chip).some((key) => key.startsWith("__reactProps"));
    });
    await start.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(board)).toHaveAttribute("data-run", "finished", { timeout: 30_000 });
    const followUp = page.locator(`${drawer} #panel-answer [data-chip-id="contact"]`);
    await followUp.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(board)).toHaveAttribute("data-run", "awaiting-approval", {
      timeout: 30_000,
    });
    await expect(field(page, "name")).toBeFocused();
    await expect(field(page, "name")).toBeInViewport();
    await typeForm(page);
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: words.deny })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator(card)).toHaveAttribute("data-approval", "denied");
    await expect(page.locator(board)).toHaveAttribute("data-run", "finished");
    expect(sent).toEqual([]);
  });
});

// A live run reaches the draft card too. Its `Start again` plays the scripted contact run with the
// form carried, and never asks `/api/agent` again. `/api/agent` is answered with `contact-run`'s
// events, as the live route would stream them.
const contactFixture = TraceSchema.parse(
  JSON.parse(readFileSync(new URL("../fixtures/contact-run.json", import.meta.url), "utf8")),
);
const LIVE_QUESTION =
  "I would like to write to Robin about a consulting project. Can you help me get in touch with them?";

// A live draft's intent is the model's choice, so a test can set it, in both the `draft_contact`
// call's input and the draft it raises.
function liveContactBody(intent: DraftIntent = "question"): string {
  const events: AgentEvent[] = contactFixture.events.map((event) => {
    switch (event.type) {
      case "run-start":
        return {
          ...event,
          runId: "live-contact",
          mode: "live",
          queryId: null,
          prompt: LIVE_QUESTION,
        };
      case "tool-call":
        return event.tool === "draft_contact" ? { ...event, input: { intent } } : event;
      case "approval-request":
        return { ...event, draft: { ...event.draft, intent } };
      default:
        return event;
    }
  });
  return events.map((event) => `${JSON.stringify(event)}\n`).join("");
}

// Opens `/?live=on`, answers `/api/agent` with the live contact stream, asks by keyboard and
// resolves once the live run awaits approval.
async function liveContactRun(page: Page, intent?: DraftIntent): Promise<Sent[]> {
  const sent: Sent[] = [];
  await stubBotIdChallenge(page);
  await page.route("**/api/agent", (route) =>
    route.fulfill({
      status: 200,
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store",
      },
      body: liveContactBody(intent),
    }),
  );
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname === "/api/contact" || pathname === "/api/agent") {
      sent.push({ url: pathname, body: request.postData(), human: null });
    }
  });
  await page.goto("/?live=on");
  await page.waitForFunction(() => {
    const input = document.querySelector('[data-region="ask"] input');
    return input !== null && Object.keys(input).some((key) => key.startsWith("__reactProps"));
  });
  const input = page.locator('[data-region="ask"] input');
  await input.fill(LIVE_QUESTION);
  await input.press("Enter");
  await expect(page.locator(board)).toHaveAttribute("data-run", "awaiting-approval", {
    timeout: 30_000,
  });
  await expect(page.locator('[data-part="replay-badge"]')).toHaveText("LIVE");
  return sent;
}

// From a settled live draft with focus on Start again: Enter plays the scripted contact run, whose
// draft opens with the carried form and focus on Approve and send.
async function startAgainFromLive(page: Page): Promise<void> {
  await expect(page.getByRole("button", { name: words.again })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-part="replay-badge"]')).toHaveText(
    `${config.ui.top.badge} · scripted`,
  );
  await expect(page.locator(board)).toHaveAttribute("data-run", "awaiting-approval", {
    timeout: 30_000,
  });
  await expect(page.locator(card)).toHaveAttribute("data-approval", "pending");
  await expectForm(page, FORM);
  await expect(page.getByRole("button", { name: words.approve })).toBeFocused();
}

test.describe("the contact draft of a live run", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("deny, then Start again plays the contact query with the form carried", async ({ page }) => {
    test.setTimeout(90_000);
    const sent = await liveContactRun(page);
    await typeForm(page);
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: words.deny })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator(card)).toHaveAttribute("data-approval", "denied");
    await expect(page.locator(label)).toHaveText("not sent");
    await startAgainFromLive(page);
    // The live endpoint was asked once, by the question; Start again asked it nothing.
    expect(sent.map((request) => request.url)).toEqual(["/api/agent"]);
  });

  test("a failed send, then Start again plays the contact query with the form carried", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const message = "The mail service is down. Nothing was sent.";
    await intercept(page, 502, { state: "refused", message });
    const sent = await liveContactRun(page);
    await typeForm(page);
    await expect(page.getByRole("button", { name: words.approve })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator(card)).toHaveAttribute("data-approval", "failed");
    await expect(page.locator(`${card} .dnote`)).toHaveText(`${words.notSent} ${message}`);
    await startAgainFromLive(page);
    expect(sent.map((request) => request.url)).toEqual(["/api/agent", "/api/contact"]);
  });

  // The scripted run always drafts `question`, so the live draft's intent is carried with the form,
  // and the send after Start again posts it.
  test("Start again after a live draft sends the live draft's intent", async ({ page }) => {
    test.setTimeout(90_000);
    await intercept(page, 200, { state: "sent", message: "Sent. Robin will reply by email." });
    const sent = await liveContactRun(page, "project");
    await typeForm(page);
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: words.deny })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator(card)).toHaveAttribute("data-approval", "denied");
    await startAgainFromLive(page);
    await page.keyboard.press("Enter");
    await expect(page.locator(card)).toHaveAttribute("data-approval", "sent");
    expect(sent.map((request) => request.url)).toEqual(["/api/agent", "/api/contact"]);
    expect(JSON.parse(sent[1]?.body ?? "null")).toEqual({ ...FORM, intent: "project" });
  });
});
