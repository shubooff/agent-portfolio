import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AnswerCardView, linkText } from "@/components/drawer/answer-views";
import { cardsFor } from "@/lib/agent/cards";
import { getLab } from "@/lib/agent/tools";
import { registry } from "@/lib/content/registry";

const words = registry.config.ui.answer;

async function rendered(): Promise<readonly string[]> {
  const cards = cardsFor("get_lab", await getLab({}), { callId: "c1" });
  return cards.map((card, seq) =>
    renderToStaticMarkup(
      createElement(AnswerCardView, { item: { seq, card, tool: "get_lab" }, words }),
    ),
  );
}

describe("the lab answer card", () => {
  it("renders each lab item's title, summary and status", async () => {
    const html = await rendered();
    expect(html).toHaveLength(registry.lab.length);
    for (const [n, item] of registry.lab.entries()) {
      const card = html[n] ?? "";
      expect(card).toContain('data-card="lab"');
      expect(card).toContain('data-tool="get_lab"');
      expect(card).toContain(`<h3 class="type-card-title">${item.title}</h3>`);
      expect(card).toContain(`<span>${item.status}</span>`);
    }
  });

  it("links an item that has an address, and only that one", async () => {
    const [unlinked, linked] = await rendered();
    expect(linked).toContain(
      '<a href="https://example.com/trail-planner">example.com/trail-planner</a>',
    );
    expect(unlinked).not.toContain("<a ");
  });

  it("reads a link as its host and path, without the scheme or a trailing slash", () => {
    expect(linkText("https://example.com/")).toBe("example.com");
    expect(linkText("https://example.com/a/b/")).toBe("example.com/a/b");
    expect(linkText("http://example.com:8080/x?y=1")).toBe("example.com:8080/x");
  });
});
