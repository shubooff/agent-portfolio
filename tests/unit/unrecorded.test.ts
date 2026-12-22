import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ToolCardView } from "@/components/board/card-views";
import { DraftCardView } from "@/components/drawer/draft-views";
import type { FormField } from "@/lib/contact/approval";
import { hasRecording } from "@/lib/replay/trace-file";
import type { DraftView } from "@/lib/run/selectors";
import config from "../sample-site/agent.config";

// What a site shows before its owner has recorded answers or set up email.

const tool = config.tools.find((candidate) => candidate.name === "get_projects");
if (tool === undefined) throw new Error("the sample config has no get_projects");

describe("a question without a recorded run", () => {
  it("is told apart by its file", () => {
    expect(hasRecording("story", "tests/sample-site/traces")).toBe(true);
    expect(hasRecording("never-recorded", "tests/sample-site/traces")).toBe(false);
    expect(hasRecording("story", "no-such-folder")).toBe(false);
    expect(hasRecording("../agent.config", "tests/sample-site/traces")).toBe(false);
  });

  it("turns its tool card into a link to the same content on the résumé", () => {
    const view = { s: "idle", line: null } as const;
    const card = (section: string | null): string =>
      renderToStaticMarkup(createElement(ToolCardView, { tool, mcpTag: "MCP", view, section }));
    expect(card("/resume#cv-projects")).toMatch(/^<a [^>]*href="\/resume#cv-projects"/);
    expect(card(null)).toMatch(/^<button /);
  });
});

describe("the contact card's own address", () => {
  const draft = (state: DraftView["state"], email: string | null): string =>
    renderToStaticMarkup(
      createElement(DraftCardView, {
        view: {
          runId: "r1",
          callId: "c1",
          state,
          message: null,
          draft: { to: "Robin", name: "", email: "", message: "", intent: "question" },
        } as unknown as DraftView,
        words: config.ui.contact,
        form: { name: "", email: "", message: "" },
        errors: new Set<FormField>(),
        idPrefix: "draft",
        email,
      }),
    );

  it.each(["pending", "failed", "denied"] as const)("is offered while %s", (state) => {
    expect(draft(state, "robin@example.com")).toContain('href="mailto:robin@example.com"');
  });

  it("is left out once the message is sent, and when the content has none", () => {
    expect(draft("sent", "robin@example.com")).not.toContain("mailto:");
    expect(draft("pending", null)).not.toContain("mailto:");
  });
});
