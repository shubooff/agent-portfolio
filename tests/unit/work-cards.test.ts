import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AnswerCardView } from "@/components/drawer/answer-views";
import { cardsFor } from "@/lib/agent/cards";
import { registry } from "@/lib/content/registry";
import { periodText } from "@/lib/period";
import type { Project, Role, ToolName } from "@/lib/schema";
import { project, role } from "./helpers/schema-fixtures";

// The project and role answer cards: when, where, for whom, and the links.

const words = registry.config.ui.answer;

function projectCard(fields: Partial<Project>): string {
  const {
    id,
    title,
    where,
    role: held,
    period,
    summary,
    figures,
    tags,
    links,
    sample,
  } = {
    ...project,
    ...fields,
  };
  const row = { id, title, where, role: held, period, text: summary, figures, tags, links, sample };
  const cards = cardsFor("get_projects", { projects: [row], itemCount: 1 }, { callId: "c1" });
  return cards.map((card) => view(card, "get_projects")).join("");
}

function roleCard(fields: Partial<Role>): string {
  const { id, title, company, period, scope, sample } = { ...role, ...fields };
  const row = { id, title, company, period, scope, proof: [], sample };
  const cards = cardsFor("get_roles", { roles: [row], itemCount: 1 }, { callId: "c1" });
  return cards.map((card) => view(card, "get_roles")).join("");
}

function view(card: ReturnType<typeof cardsFor>[number], tool: ToolName): string {
  return renderToStaticMarkup(
    createElement(AnswerCardView, { item: { seq: 1, card, tool }, words }),
  );
}

describe("a period", () => {
  it("reads as one year, two years, or a year up to the present", () => {
    expect(periodText({ from: "2024", to: "2024" }, "now")).toBe("2024");
    expect(periodText({ from: "2023", to: "2024" }, "now")).toBe("2023–2024");
    expect(periodText({ from: "2023", to: null }, "now")).toBe("2023–now");
  });
});

describe("the project answer card", () => {
  it("says where and when the work was done", () => {
    const html = projectCard({ period: { from: "2023", to: "2025" } });
    expect(html).toContain(`>${project.where} · 2023–2025</p>`);
  });

  it("names each link by its label and, for a screen reader, its project, also on a project without tags", () => {
    const link = `<a href="https://shop.example.com">Website<span class="sr-only">, ${project.title}</span></a>`;
    expect(projectCard({})).toContain(link);
    expect(projectCard({ tags: [] })).toContain(link);
  });

  it("has no link and no empty row when the project has none", () => {
    expect(projectCard({ links: [] })).not.toContain("<a ");
    expect(projectCard({ links: [], tags: [] })).not.toContain('class="tags"');
  });
});

describe("the role answer card", () => {
  it("names the company where there is one", () => {
    expect(roleCard({ company: "Example AG" })).toContain(`>Example AG · 2022–${words.present} · `);
    expect(roleCard({ company: null })).toContain(`>2022–${words.present} · `);
  });
});
