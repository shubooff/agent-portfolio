import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as tools from "../../src/lib/agent/tools";
import {
  draftContact,
  getAbout,
  getLab,
  getProjects,
  getRoles,
  getSkills,
} from "../../src/lib/agent/tools";
import { resultFacts } from "../../src/lib/agent/results";
import { registry } from "../../src/lib/content/registry";
import { AboutFieldSchema, toolSchemas, type ToolName } from "../../src/lib/schema";

function parses(tool: ToolName, output: unknown): void {
  const result = toolSchemas[tool].output.safeParse(output);
  expect(result.error?.issues ?? []).toEqual([]);
}

describe("get_about", () => {
  it("returns all four sections when no fields are asked for", async () => {
    const output = await getAbout({});
    parses("get_about", output);
    expect(output.itemCount).toBe(4);
    expect(output.story).toBe(registry.about.story);
    expect(output.principles).toEqual(registry.about.principles);
    expect(output.now).toBe(registry.about.now);
    expect(output.id).toBe("about");
    expect(output.contact).toEqual({
      id: "contact",
      email: registry.about.contact.email,
      availability: registry.about.contact.availability,
      links: registry.config.links,
    });
    expect(output.sample).toBe(registry.about.sample);
  });

  it("returns only the sections asked for, and null for the rest", async () => {
    const output = await getAbout({ fields: ["contact", "principles"] });
    parses("get_about", output);
    expect(output.story).toBeNull();
    expect(output.now).toBeNull();
    expect(output.principles).toHaveLength(registry.about.principles.length);
    expect(output.contact).not.toBeNull();
    expect(output.itemCount).toBe(2);
  });

  // The model can cite only the ids it sees, so the output must show every id the grounding check
  // counts. Covers every combination of the four sections.
  it("shows exactly the ids it reports: about beside the story, principles or now, contact on its block", async () => {
    const all = AboutFieldSchema.options;
    for (let mask = 1; mask < 1 << all.length; mask += 1) {
      const fields = all.filter((_, n) => (mask & (1 << n)) !== 0);
      const output = await getAbout({ fields });
      parses("get_about", output);
      const shown = [
        ...(output.id === null ? [] : [output.id]),
        ...(output.principles ?? []).map((principle) => principle.id),
        ...(output.contact === null ? [] : [output.contact.id]),
      ];
      expect(resultFacts("get_about", output)?.sourceIds, fields.join(",")).toEqual(shown);
      expect(output.id, fields.join(",")).toBe(
        fields.some((field) => field !== "contact") ? "about" : null,
      );
    }
    const contactOnly = await getAbout({ fields: ["contact"] });
    expect(contactOnly.id).toBeNull();
    expect(contactOnly.contact?.id).toBe("contact");
  });

  it("rejects an invalid input", async () => {
    const schema = toolSchemas.get_about.input;
    expect(schema.safeParse({ fields: [] }).success).toBe(false);
    expect(schema.safeParse({ fields: ["history"] }).success).toBe(false);
    expect(schema.safeParse({ section: "story" }).success).toBe(false);
    await expect(getAbout({ fields: [] })).rejects.toThrow();
  });
});

describe("get_skills", () => {
  it("returns every area with no filter, with proof titles and sample flags from the projects", async () => {
    const output = await getSkills({});
    parses("get_skills", output);
    expect(output.skills.map((skill) => skill.id)).toEqual(registry.skills.map((s) => s.id));
    for (const skill of output.skills) {
      for (const proof of skill.proof) {
        const project = registry.projects.find((candidate) => candidate.id === proof.id);
        expect(project?.title).toBe(proof.title);
        expect(project?.sample).toBe(proof.sample);
      }
    }
  });

  it("matches an area exactly, ignoring case", async () => {
    const output = await getSkills({ area: "ai SYSTEMS" });
    parses("get_skills", output);
    expect(output.skills.map((skill) => skill.id)).toEqual(["skill-ai-systems"]);
    expect(output.itemCount).toBe(1);
  });

  // The model often asks with one word of an area, so a word of its name, or the start of one,
  // finds it.
  it.each([
    ["AI", "skill-ai-systems"],
    ["ai", "skill-ai-systems"],
    ["systems", "skill-ai-systems"],
    [" AI systems ", "skill-ai-systems"],
    ["backend", "skill-backend"],
    ["Backend APIs", "skill-backend"],
    ["APIs", "skill-backend"],
    ["front", "skill-frontend"],
    ["FRONTEND", "skill-frontend"],
    ["arch", "skill-architecture"],
    ["platform", "skill-platform"],
  ])("finds the area for %j by its words", async (area, id) => {
    const output = await getSkills({ area });
    parses("get_skills", output);
    expect(output.skills.map((skill) => skill.id)).toEqual([id]);
  });

  // The model may also ask with a skill's name. When no area matches, the areas holding a matching
  // skill answer.
  it.each([
    ["GraphQL", ["skill-backend"]],
    ["graphql", ["skill-backend"]],
    ["Terraform", ["skill-platform"]],
    ["next.js", ["skill-frontend"]],
    ["Next", ["skill-frontend"]],
    ["react", ["skill-frontend"]],
    ["PostgreSQL", ["skill-backend"]],
    ["postgres", ["skill-backend"]],
    ["GraphQL", ["skill-backend"]],
    ["MCP servers", ["skill-ai-systems"]],
    ["mcp", ["skill-ai-systems"]],
    ["fine-tuning", ["skill-ai-systems"]],
    ["Docker", ["skill-platform"]],
    ["design", ["skill-ai-systems", "skill-architecture", "skill-frontend"]],
    // Matched as words, in any order: "Design systems" is a Frontend skill.
    ["systems design", ["skill-frontend"]],
  ])("finds the area holding the skill %j", async (name, ids) => {
    const output = await getSkills({ area: name });
    parses("get_skills", output);
    expect(output.skills.map((skill) => skill.id).toSorted()).toEqual(ids);
    expect(output.itemCount).toBe(ids.length);
  });

  // "API" starts a word of "Backend and APIs", so it answers that area alone and not also
  // Architecture, which holds the skill "API and schema design".
  it("matches an area before a skill's name", async () => {
    const apis = await getSkills({ area: "API" });
    expect(apis.skills.map((skill) => skill.id)).toEqual(["skill-backend"]);
  });

  it.each([
    "Cooking",
    "Kubernetes",
    "Java",
    "nextjs",
    "graph ql",
    "AI engineering",
    "end",
    "a",
    "-",
    "tems",
    "frontend apis",
  ])("answers %j, which names no area and no skill, with no skills, not an error", async (area) => {
    const output = await getSkills({ area });
    expect(output).toEqual({ skills: [], itemCount: 0 });
  });

  it("reads the areas from the content, so the matched areas are the content's own", () => {
    // The table above names the content's five areas. This keeps it in step when they change.
    expect(registry.skills.map((skill) => skill.area).toSorted()).toEqual([
      "AI systems",
      "Architecture",
      "Backend and APIs",
      "Frontend",
      "Platform",
    ]);
  });

  it("rejects an invalid input", () => {
    const schema = toolSchemas.get_skills.input;
    expect(schema.safeParse({ area: "" }).success).toBe(false);
    expect(schema.safeParse({ for: "tech lead" }).success).toBe(false);
  });
});

describe("get_projects", () => {
  it("returns every project with its summary unless the detail is asked for", async () => {
    const output = await getProjects({ detail: false });
    parses("get_projects", output);
    expect(output.projects.map((p) => p.id)).toEqual(registry.projects.map((p) => p.id));
    for (const row of output.projects) {
      expect(row.text).toBe(registry.projects.find((p) => p.id === row.id)?.summary);
    }
    const detailed = await getProjects({ detail: true });
    for (const row of detailed.projects) {
      expect(row.text).toBe(registry.projects.find((p) => p.id === row.id)?.detail);
    }
  });

  it("filters by id, and by a case-insensitive substring of the role, both together", async () => {
    expect(
      (await getProjects({ id: "project-booking-migration", detail: false })).projects,
    ).toHaveLength(1);
    expect((await getProjects({ id: "project-nothing", detail: false })).itemCount).toBe(0);

    const byRole = await getProjects({ role: "ARCHITECT", detail: false });
    expect(byRole.projects.map((p) => p.id).sort()).toEqual(
      registry.projects
        .filter((p) => p.role.toLowerCase().includes("architect"))
        .map((p) => p.id)
        .sort(),
    );
    const both = await getProjects({
      id: "project-booking-migration",
      role: "architect",
      detail: false,
    });
    expect(both.itemCount).toBe(0);
  });

  it("rejects an invalid input", () => {
    const schema = toolSchemas.get_projects.input;
    expect(schema.safeParse({ id: "skill-backend" }).success).toBe(false);
    expect(schema.safeParse({ role: "a" }).success).toBe(false);
    expect(schema.safeParse({ detail: "yes" }).success).toBe(false);
    expect(schema.parse({}).detail).toBe(false);
  });
});

describe("get_roles", () => {
  it("returns every role with no filter", async () => {
    const output = await getRoles({});
    parses("get_roles", output);
    expect(output.roles.map((role) => role.id)).toEqual(registry.roles.map((role) => role.id));
  });

  it("filters by a case-insensitive substring of the title", async () => {
    const output = await getRoles({ role: "ARCHITECT" });
    expect(output.roles.map((role) => role.id)).toEqual(["role-solutions-architect"]);
    expect((await getRoles({ role: "astronaut" })).itemCount).toBe(0);
  });

  it("rejects an invalid input", () => {
    const schema = toolSchemas.get_roles.input;
    expect(schema.safeParse({ role: "x" }).success).toBe(false);
    expect(schema.safeParse({ title: "lead" }).success).toBe(false);
  });
});

describe("get_lab", () => {
  it("is built and given to the model and to MCP", () => {
    const entry = registry.tools.find((tool) => tool.name === "get_lab");
    expect([entry?.status, entry?.mcp, entry?.query]).toEqual(["built", "exposed", "now"]);
    expect(registry.modelTools).toContain("get_lab");
    expect(registry.mcpTools).toContain("get_lab");
    expect(Object.keys(tools)).toContain("getLab");
  });

  it("returns every lab item in the registry's order, each field as the content holds it", async () => {
    const output = await getLab({});
    parses("get_lab", output);
    expect(output.itemCount).toBe(registry.lab.length);
    expect(output.items).toEqual(registry.lab.map(({ kind: _kind, ...item }) => item));
    expect(output.items.map((item) => item.id)).toEqual(["lab-reading-agent", "lab-trail-planner"]);
  });

  it("takes no input: an empty object, nothing else", async () => {
    const schema = toolSchemas.get_lab.input;
    expect(schema.safeParse({}).success).toBe(true);
    expect(schema.safeParse({ status: "building" }).success).toBe(false);
    expect(schema.safeParse(null).success).toBe(false);
    await expect(getLab({ status: "idea" } as never)).rejects.toThrow();
  });

  it("is counted and cited by resultFacts: each item's id", async () => {
    expect(resultFacts("get_lab", await getLab({}))).toEqual({
      summary: "2 lab items",
      itemCount: 2,
      sourceIds: ["lab-reading-agent", "lab-trail-planner"],
    });
    expect(resultFacts("get_lab", { items: [], itemCount: 1 })).toBeNull();
  });
});

describe("draft_contact", () => {
  it("returns a draft with empty visitor fields and the visitor's message, and nothing else", async () => {
    const output = await draftContact({ intent: "role" }, { question: "Can I hire him?" });
    parses("draft_contact", output);
    expect(output).toEqual({ draft: { intent: "role", name: "", email: "", message: "" } });

    const written = await draftContact(
      { intent: "question", message: "Is he available in May?" },
      { question: "Ask him: Is he available in May?" },
    );
    expect(written.draft).toEqual({
      intent: "question",
      name: "",
      email: "",
      message: "Is he available in May?",
    });
  });

  it("has no field for a recipient, a name or an address", () => {
    const schema = toolSchemas.draft_contact.input;
    expect(schema.safeParse({ intent: "role", to: "x@example.com" }).success).toBe(false);
    expect(schema.safeParse({ intent: "role", email: "x@example.com" }).success).toBe(false);
    expect(schema.safeParse({ intent: "role", name: "Ada" }).success).toBe(false);
    expect(schema.safeParse({ intent: "hire" }).success).toBe(false);
    expect(schema.safeParse({ intent: "role", message: "" }).success).toBe(false);
  });

  it("reports a draft that waits for a person, citing nothing", async () => {
    expect(
      resultFacts(
        "draft_contact",
        await draftContact({ intent: "other" }, { question: "How do I reach him?" }),
      ),
    ).toEqual({
      summary: "draft · waits for you",
      itemCount: 0,
      sourceIds: [],
    });
  });

  // The tool only drafts. Nothing it imports, directly or not, may reach the mail function or the
  // mail client.
  it("imports nothing that can send", () => {
    const root = path.resolve(import.meta.dirname, "../..");
    const seen = new Set<string>();
    const packages = new Set<string>();
    const queue = [path.join(root, "src/lib/agent/tools.ts")];
    for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
      if (seen.has(file)) continue;
      seen.add(file);
      const source = readFileSync(file, "utf8");
      for (const [, specifier = ""] of source.matchAll(/(?:from|import)\s*\(?\s*"([^"]+)"/g)) {
        if (specifier.startsWith(".") || specifier.startsWith("@/")) {
          const base = specifier.startsWith("@/")
            ? path.join(root, "src", specifier.slice(2))
            : path.resolve(path.dirname(file), specifier);
          queue.push(resolveModule(base));
        } else {
          packages.add(specifier);
        }
      }
    }
    expect(seen.size).toBeGreaterThan(2);
    expect([...seen].filter((file) => file.endsWith(path.join("agent", "dispatch.ts")))).toEqual(
      [],
    );
    expect([...packages].filter((name) => name === "resend" || name.startsWith("resend/"))).toEqual(
      [],
    );
  });
});

function resolveModule(base: string): string {
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
    try {
      readFileSync(candidate, "utf8");
      return candidate;
    } catch {
      continue;
    }
  }
  throw new Error(`cannot resolve ${base}`);
}
