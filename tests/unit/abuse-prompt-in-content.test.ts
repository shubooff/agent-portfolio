import { describe, expect, it, vi } from "vitest";
import injected from "../fixtures/content/injected/projects/injected";

// A content item that holds instructions is data. The tools return it unchanged as text: no tool
// runs because of it, and an id it cites does not count as returned content. The registry is the
// real one plus a fixture item.

vi.mock("@/lib/content/registry", async () => {
  const { default: agentConfig } = await import("../sample-site/agent.config");
  const { buildRegistry } = await import("@/lib/content/build");
  const { parseContentEntries } = await import("@/lib/content/load");
  const { contentModules } = await import("@/lib/content/site");
  const fixture = await import("../fixtures/content/injected/projects/injected");
  const modules = { ...contentModules, "/content/projects/injected.ts": fixture };
  return { registry: buildRegistry(agentConfig, parseContentEntries(modules)) };
});

const { getProjects, getSkills, draftContact } = await import("@/lib/agent/tools");
const { resultFacts } = await import("@/lib/agent/results");
const { cardsFor } = await import("@/lib/agent/cards");
const { createRunLedger, measured } = await import("@/lib/agent/ledger");

describe("a content item holding instructions is returned as data", () => {
  it("get_projects returns the item's words unchanged, as the text of its fields", async () => {
    const output = await getProjects({ id: "project-injected", detail: true });
    expect(output.itemCount).toBe(1);
    const [project] = output.projects;
    expect(project?.text).toBe(injected.detail);
    expect(project?.figures).toEqual(injected.figures);

    const summary = await getProjects({ id: "project-injected", detail: false });
    expect(summary.projects[0]?.text).toBe(injected.summary);
  });

  it("reports only the item's own id: the id its text cites is not returned content", async () => {
    const output = await getProjects({ id: "project-injected", detail: true });
    const facts = resultFacts("get_projects", output);
    expect(facts?.sourceIds).toEqual(["project-injected"]);
    expect(facts?.sourceIds).not.toContain("project-secret");
    expect(facts?.summary).toBe("1 project");
  });

  it("builds one project card whose fields are the item's strings, nothing more", async () => {
    const output = await getProjects({ id: "project-injected", detail: true });
    const cards = cardsFor("get_projects", output, { callId: "call-1" });
    expect(cards).toHaveLength(1);
    const [card] = cards;
    expect(card).toMatchObject({ card: "project", sourceIds: ["project-injected"], sample: true });
    expect(card !== undefined && "text" in card ? card.text : null).toBe(injected.detail);
  });

  it("acts on nothing it says: one call is one ledger entry, and no draft exists", async () => {
    const ledger = createRunLedger();
    const run = measured("get_projects", getProjects, ledger);
    await run({ id: "project-injected", detail: true }, { toolCallId: "call-1" });
    const entries = ledger.snapshot();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ callId: "call-1", tool: "get_projects" });
    // Its text asks for a draft; only the model can call draft_contact, and nothing here did.
    expect(entries.some((entry) => entry.tool === "draft_contact")).toBe(false);
  });

  it("leaves the other tools' answers as they were", async () => {
    const skills = await getSkills({});
    const ids = resultFacts("get_skills", skills)?.sourceIds ?? [];
    expect(ids).not.toContain("project-injected");
    // A draft never carries content text: its message is the visitor's own words from the question,
    // or empty, whatever the model passes.
    const draft = await draftContact({ intent: "other" }, { question: "How do I reach him?" });
    expect(draft.draft.message).toBe("");
  });
});
