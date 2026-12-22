import { describe, expect, it } from "vitest";
import { cardsFor, type CardContext } from "../../src/lib/agent/cards";
import { resultFacts } from "../../src/lib/agent/results";
import {
  draftContact,
  getAbout,
  getLab,
  getProjects,
  getRoles,
  getSkills,
} from "../../src/lib/agent/tools";
import { registry } from "../../src/lib/content/registry";
import {
  AnswerCardSchema,
  type AnswerCard,
  type ToolName,
  type ToolOutput,
} from "../../src/lib/schema";
import * as valid from "./helpers/schema-fixtures";

// Every tool gives cards that validate against the answer-card schema and cite only what the
// tool-result event carries.

const context: CardContext = { callId: "call-7" };

function validCards(cards: readonly AnswerCard[]): AnswerCard[] {
  return cards.map((card) => {
    const result = AnswerCardSchema.safeParse(card);
    expect(result.error?.issues ?? []).toEqual([]);
    return card;
  });
}

function checkAgainstFacts<K extends ToolName>(tool: K, output: ToolOutput<K>): AnswerCard[] {
  const facts = resultFacts(tool, output);
  expect(facts).not.toBeNull();
  const cards = validCards(cardsFor(tool, output, context));
  for (const card of cards) {
    for (const id of card.sourceIds) expect(facts?.sourceIds).toContain(id);
  }
  expect(cards.map((card) => card.id)).toEqual(cards.map((_, n) => `call-7-${String(n)}`));
  return cards;
}

describe("cardsFor", () => {
  it("builds the four about cards, citing the about item, the principles and the contact block", async () => {
    const output = await getAbout({});
    const cards = checkAgainstFacts("get_about", output);
    expect(cards.map((card) => card.card)).toEqual(["story", "principles", "now", "contact"]);
    expect(cards.every((card) => card.sample === registry.about.sample)).toBe(true);
    const principles = cards.find((card) => card.card === "principles");
    expect(principles?.sourceIds).toEqual([
      "about",
      ...registry.about.principles.map((principle) => principle.id),
    ]);
    const contact = cards.find((card) => card.card === "contact");
    expect(contact?.sourceIds).toEqual(["contact"]);
    if (contact?.card === "contact") expect(contact.links).toEqual(registry.config.links);
  });

  it("builds only the about cards that were asked for", async () => {
    const cards = checkAgainstFacts("get_about", await getAbout({ fields: ["now"] }));
    expect(cards.map((card) => card.card)).toEqual(["now"]);
    expect(resultFacts("get_about", await getAbout({ fields: ["now"] }))?.sourceIds).toEqual([
      "about",
    ]);
  });

  it("builds one skill card per area, citing the skill and its proof projects", async () => {
    const output = await getSkills({});
    const cards = checkAgainstFacts("get_skills", output);
    expect(cards).toHaveLength(registry.skills.length);
    for (const [n, card] of cards.entries()) {
      const row = output.skills[n];
      expect(card.card).toBe("skill");
      expect(card.sourceIds).toEqual([row?.id, ...(row?.proof.map((proof) => proof.id) ?? [])]);
    }
  });

  it("builds one project card per project, with the text the call asked for", async () => {
    const output = await getProjects({ detail: true });
    const cards = checkAgainstFacts("get_projects", output);
    expect(cards).toHaveLength(registry.projects.length);
    for (const [n, card] of cards.entries()) {
      expect(card.sourceIds).toEqual([output.projects[n]?.id]);
      if (card.card === "project") expect(card.text).toBe(output.projects[n]?.text);
    }
  });

  it("builds one role card per role, citing the role and its proof projects", async () => {
    const output = await getRoles({});
    const cards = checkAgainstFacts("get_roles", output);
    expect(cards.map((card) => card.card)).toEqual(registry.roles.map(() => "role"));
  });

  it("builds a lab card per item, citing the item, its link with it", async () => {
    const output = await getLab({});
    const cards = checkAgainstFacts("get_lab", output);
    expect(cards).toEqual(
      registry.lab.map((item, n) => ({
        card: "lab",
        id: `call-7-${String(n)}`,
        sourceIds: [item.id],
        sample: item.sample,
        title: item.title,
        summary: item.summary,
        status: item.status,
        href: item.href,
      })),
    );
    expect(cards.map((card) => (card.card === "lab" ? card.href : undefined))).toEqual([
      null,
      "https://example.com/trail-planner",
    ]);
  });

  it("builds a sample lab card from a sample row", () => {
    const { kind: _kind, ...lab } = valid.lab;
    const output: ToolOutput<"get_lab"> = { items: [lab], itemCount: 1 };
    const cards = checkAgainstFacts("get_lab", output);
    expect(cards.map((card) => [card.card, card.sample])).toEqual([["lab", lab.sample]]);
    expect(cards[0]?.sourceIds).toEqual([lab.id]);
  });

  it("builds a draft card that cites nothing and is never a sample", async () => {
    const output = await draftContact(
      { intent: "project", message: "About the checkout work." },
      { question: "Contact him: About the checkout work." },
    );
    const cards = checkAgainstFacts("draft_contact", output);
    expect(cards).toEqual([
      {
        card: "draft",
        id: "call-7-0",
        sourceIds: [],
        sample: false,
        callId: "call-7",
        draft: output.draft,
      },
    ]);
  });

  it("builds no card from an empty result", async () => {
    expect(cardsFor("get_skills", await getSkills({ area: "Cooking" }), context)).toEqual([]);
    expect(
      cardsFor("get_projects", await getProjects({ id: "project-none", detail: false }), context),
    ).toEqual([]);
    expect(cardsFor("get_roles", await getRoles({ role: "astronaut" }), context)).toEqual([]);
    expect(cardsFor("get_lab", { items: [], itemCount: 0 }, context)).toEqual([]);
  });

  it("marks a card sample when its row is, and not when it is not", async () => {
    const output = await getProjects({ detail: false });
    const [first, ...rest] = output.projects;
    if (first === undefined) throw new Error("the sample content has projects");
    const mixed = { ...output, projects: [{ ...first, sample: false }, ...rest] };
    const cards = validCards(cardsFor("get_projects", mixed, context));
    expect(cards.map((card) => card.sample)).toEqual(mixed.projects.map((row) => row.sample));
  });

  // A real skill or role can cite a project that is still a sample. The card shows that project's
  // title, so it counts as a sample.
  it("marks a skill or role card sample when its row is not but a proof project it cites is", async () => {
    const skills = await getSkills({});
    const skill = skills.skills.find((row) => row.proof.length > 0);
    if (skill === undefined) throw new Error("the sample content has a skill with proof");
    const proof = skill.proof.map((row, n) => ({ ...row, sample: n === 0 }));
    const skillCards = validCards(
      cardsFor(
        "get_skills",
        { skills: [{ ...skill, sample: false, proof }], itemCount: 1 },
        context,
      ),
    );
    expect(skillCards.map((card) => card.sample)).toEqual([true]);

    const roles = await getRoles({});
    const role = roles.roles.find((row) => row.proof.length > 0);
    if (role === undefined) throw new Error("the sample content has a role with proof");
    const roleProof = role.proof.map((row, n) => ({ ...row, sample: n === 0 }));
    const roleCards = validCards(
      cardsFor(
        "get_roles",
        { roles: [{ ...role, sample: false, proof: roleProof }], itemCount: 1 },
        context,
      ),
    );
    expect(roleCards.map((card) => card.sample)).toEqual([true]);

    const real = (rows: typeof proof) => rows.map((row) => ({ ...row, sample: false }));
    expect(
      cardsFor(
        "get_skills",
        { skills: [{ ...skill, sample: false, proof: real(proof) }], itemCount: 1 },
        context,
      ).map((card) => card.sample),
    ).toEqual([false]);
    expect(
      cardsFor(
        "get_roles",
        { roles: [{ ...role, sample: false, proof: real(roleProof) }], itemCount: 1 },
        context,
      ).map((card) => card.sample),
    ).toEqual([false]);
  });
});

describe("resultFacts", () => {
  it("summarises what came back in words", async () => {
    expect(resultFacts("get_projects", await getProjects({ detail: false }))?.summary).toBe(
      `${String(registry.projects.length)} projects`,
    );
    expect(resultFacts("get_skills", await getSkills({ area: "AI systems" }))?.summary).toBe(
      `1 area · ${String(registry.skills.find((s) => s.id === "skill-ai-systems")?.items.length)} skills`,
    );
    expect(
      resultFacts("get_about", await getAbout({ fields: ["story", "principles"] }))?.summary,
    ).toBe(`story · ${String(registry.about.principles.length)} principles`);
    expect(resultFacts("get_roles", await getRoles({ role: "architect" }))?.summary).toBe("1 role");
  });

  it("returns null for an output its tool's schema refuses", () => {
    expect(resultFacts("get_projects", { projects: [], itemCount: 2 })).toBeNull();
    expect(resultFacts("get_about", "story")).toBeNull();
    expect(resultFacts("draft_contact", { draft: { intent: "role" } })).toBeNull();
  });
});
