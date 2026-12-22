import { describe, expect, it } from "vitest";
import agentConfig from "../sample-site/agent.config";
import { buildRegistry } from "../../src/lib/content/build";
import { parseContentEntries } from "../../src/lib/content/load";
import { registry } from "../../src/lib/content/registry";
import { AgentConfigSchema, type AgentConfig } from "../../src/lib/schema";
import * as valid from "./helpers/schema-fixtures";

// What the glob in src/lib/content/modules.ts hands the loader: path to module namespace.
function modules(entries: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  return Object.fromEntries(
    Object.entries(entries).map(([path, item]) => [path, { default: item }]),
  );
}

function build(entries: Readonly<Record<string, unknown>>, config: AgentConfig = agentConfig) {
  return buildRegistry(config, parseContentEntries(entries));
}

const fiveKinds = {
  "/content/about.ts": valid.about,
  "/content/skills/architecture.ts": valid.skill,
  "/content/projects/checkout.ts": valid.project,
  "/content/roles/tech-lead.ts": valid.role,
  "/content/lab/agent.ts": valid.lab,
};

describe("agent.config.ts", () => {
  it("parses at module load and carries the expected settings", () => {
    expect(AgentConfigSchema.safeParse(agentConfig).success).toBe(true);
    expect(agentConfig.tools.map((tool) => [tool.name, tool.status, tool.mcp])).toEqual([
      ["get_about", "built", "exposed"],
      ["get_skills", "built", "exposed"],
      ["get_projects", "built", "exposed"],
      ["get_roles", "built", "exposed"],
      ["get_lab", "built", "exposed"],
      ["draft_contact", "built", "never"],
    ]);
    expect(agentConfig.contextCards.map((card) => [card.id, card.shows])).toEqual([
      ["who", "none"],
      ["profile", "none"],
      ["question", "prompt-chars"],
      ["rules", "none"],
      ["tools", "tool-count"],
      ["format", "none"],
      ["limits", "step"],
    ]);
    expect(agentConfig.featuredQueries.map((query) => query.id)).toEqual([
      "work",
      "now",
      "story",
      "learning",
      "contact",
      "ai",
      "agent",
      "tech",
      "approach",
      "mcp-skills",
    ]);
    expect(agentConfig.features.livePrompts).toBe(true);
  });

  it("carries the five commands", () => {
    expect(agentConfig.commands.map((command) => [command.name, command.action])).toEqual([
      ["whoami", { kind: "replay", queryId: "story" }],
      ["stack", { kind: "tab", tab: "colophon", anchor: null }],
      ["rules", { kind: "tab", tab: "colophon", anchor: "rules" }],
      ["replay", { kind: "boot" }],
      ["help", { kind: "help" }],
    ]);
  });
});

describe("the module-level registry over content/", () => {
  it("loads the real config and the real content", () => {
    expect(registry.config).toBe(agentConfig);
    expect(registry.about.principles.map((principle) => principle.id)).toEqual([
      "principle-accessible",
      "principle-contract",
      "principle-sources",
      "principle-automate",
      "principle-measure",
    ]);
    expect(registry.about.contact.email).toBe("robin@example.com");
    expect(registry.skills.map((skill) => skill.id)).toEqual([
      "skill-ai-systems",
      "skill-architecture",
      "skill-backend",
      "skill-frontend",
      "skill-platform",
    ]);
    expect(registry.projects.map((project) => project.id)).toEqual([
      "project-agent",
      "project-knowledge-base",
      "project-booking-migration",
      "project-reporting-portal",
      "project-component-libraries",
      "project-storefronts",
      "project-marketing-sites",
    ]);
    expect(registry.roles.map((role) => role.id)).toEqual([
      "role-ai-engineer",
      "role-solutions-architect",
      "role-full-stack",
    ]);
    expect(registry.lab.map((item) => item.id)).toEqual(["lab-reading-agent", "lab-trail-planner"]);
  });

  it("flags no item and not the identity as a sample", () => {
    expect(registry.items.filter((item) => item.sample)).toEqual([]);
    expect(registry.config.identity.sample).toBe(false);
    expect(registry.hasSamples).toBe(false);
  });

  it("derives the tool lists from the config", () => {
    expect(registry.tools).toBe(agentConfig.tools);
    expect(registry.modelTools).toEqual([
      "get_about",
      "get_skills",
      "get_projects",
      "get_roles",
      "get_lab",
      "draft_contact",
    ]);
    expect(registry.mcpTools).toEqual([
      "get_about",
      "get_skills",
      "get_projects",
      "get_roles",
      "get_lab",
    ]);
    expect(registry.featured).toBe(agentConfig.featuredQueries);
    expect(registry.commands).toBe(agentConfig.commands);
  });

  it("finds principles and the contact block by id, with the about item they belong to", () => {
    const principle = registry.byId("principle-sources");
    expect(principle?.kind).toBe("principle");
    if (principle?.kind === "principle") expect(principle.about).toBe(registry.about);
    expect(registry.byId("contact")?.kind).toBe("contact");
    expect(registry.byId("about")?.kind).toBe("item");
    expect(registry.byId("project-agent")?.kind).toBe("item");
    expect(registry.byId("project-nope")).toBeUndefined();
  });
});

describe("a bad content file fails the load with its path and its field", () => {
  it("names the file and the failing field, loading the broken fixture directory", () => {
    const fixtures = import.meta.glob("/tests/fixtures/content/broken/**/*.ts", { eager: true });
    expect(Object.keys(fixtures)).toHaveLength(2);
    expect(() => build(fixtures)).toThrow(
      /\/tests\/fixtures\/content\/broken\/projects\/checkout\.ts: does not match its schema/,
    );
    expect(() => build(fixtures)).toThrow(/period\.from/);
  });

  it("rejects an unknown kind", () => {
    expect(() => build(modules({ "/content/x.ts": { ...valid.lab, kind: "note" } }))).toThrow(
      /\/content\/x\.ts/,
    );
  });

  it("rejects an item that is not an object", () => {
    expect(() => build(modules({ "/content/x.ts": undefined }))).toThrow(/\/content\/x\.ts/);
  });

  it("rejects a file that default-exports nothing", () => {
    expect(() => build({ "/content/x.ts": { named: valid.lab } })).toThrow(
      /\/content\/x\.ts: must default-export one content item/,
    );
  });
});

describe("cross-references", () => {
  it("accepts one well-formed item of each kind", () => {
    expect(build(modules(fiveKinds)).items).toHaveLength(5);
  });

  // Each kind's schema checks its id's prefix, so only two files of one kind can share an id.
  it("rejects two items sharing an id, naming both files", () => {
    expect(() =>
      build(
        modules({
          ...fiveKinds,
          "/content/roles/clash.ts": { ...valid.role },
        }),
      ),
    ).toThrow(
      /\/content\/roles\/tech-lead\.ts: id 'role-tech-lead' is already used by \/content\/roles\/clash\.ts/,
    );
  });

  it("indexes the principles with the top-level ids, so a repeated principle is a duplicate", () => {
    expect(() =>
      build(
        modules({
          "/content/about.ts": {
            ...valid.about,
            principles: [
              { id: "principle-contract", text: "One." },
              { id: "principle-contract", text: "Two." },
            ],
          },
        }),
      ),
    ).toThrow(/\/content\/about\.ts: id 'principle-contract' is already used/);
  });

  it("rejects a proof naming no project", () => {
    expect(() =>
      build(
        modules({
          ...fiveKinds,
          "/content/skills/architecture.ts": { ...valid.skill, proof: ["project-nowhere"] },
        }),
      ),
    ).toThrow(/\/content\/skills\/architecture\.ts: proof names 'project-nowhere'/);
  });

  it("rejects two about items, and none", () => {
    expect(() => build(modules({ ...fiveKinds, "/content/about-again.ts": valid.about }))).toThrow(
      /id 'about' is already used/,
    );
    const { "/content/about.ts": _about, ...withoutAbout } = fiveKinds;
    expect(() => build(modules(withoutAbout))).toThrow(/no about item/);
  });

  it("rejects a featured MCP query whose input its tool refuses", () => {
    const config: AgentConfig = {
      ...agentConfig,
      featuredQueries: agentConfig.featuredQueries.map((query) =>
        query.mcp === undefined ? query : { ...query, mcp: { ...query.mcp, input: { area: "" } } },
      ),
    };
    expect(() => build(modules(fiveKinds), config)).toThrow(
      /agent\.config\.ts: featuredQueries\[9\] \('mcp-skills'\) has an mcp\.input that get_skills refuses/,
    );
  });
});

describe("items, lookups and ordering", () => {
  it("sorts by kind, then first year descending, then id", () => {
    const ids = build(
      modules({
        ...fiveKinds,
        "/content/projects/old.ts": {
          ...valid.project,
          id: "project-old",
          period: { from: "2019", to: null },
        },
        "/content/projects/new.ts": {
          ...valid.project,
          id: "project-new",
          period: { from: "2026", to: null },
        },
        "/content/projects/same.ts": {
          ...valid.project,
          id: "project-a",
          period: { from: "2025", to: null },
        },
        "/content/roles/early.ts": {
          ...valid.role,
          id: "role-early",
          period: { from: "2010", to: "2012" },
        },
        "/content/skills/z.ts": { ...valid.skill, id: "skill-a" },
      }),
    ).items.map((item) => item.id);
    expect(ids).toEqual([
      "about",
      "skill-a",
      "skill-architecture",
      "project-new",
      "project-a",
      "project-checkout",
      "project-old",
      "role-tech-lead",
      "role-early",
      "lab-agent",
    ]);
  });

  it("breaks a tie on id and is stable across builds", () => {
    const entries = modules({
      ...fiveKinds,
      "/content/projects/z.ts": { ...valid.project, id: "project-aaa" },
    });
    const once = build(entries).items.map((item) => item.id);
    expect(once.indexOf("project-aaa")).toBeLessThan(once.indexOf("project-checkout"));
    expect(build(entries).items.map((item) => item.id)).toEqual(once);
  });

  it("reports samples from the items as well as from the identity", () => {
    const real = Object.fromEntries(
      Object.entries(fiveKinds).map(([path, item]) => [path, { ...item, sample: false }]),
    );
    const realIdentity: AgentConfig = {
      ...agentConfig,
      identity: { ...agentConfig.identity, sample: false },
    };
    const sampleIdentity: AgentConfig = {
      ...agentConfig,
      identity: { ...agentConfig.identity, sample: true },
    };
    expect(build(modules(real), realIdentity).hasSamples).toBe(false);
    expect(build(modules(real), sampleIdentity).hasSamples).toBe(true);
    expect(
      build(modules({ ...real, "/content/lab/agent.ts": valid.lab }), realIdentity).hasSamples,
    ).toBe(true);
  });

  it("serves no MCP tools while features.mcp is off", () => {
    const off: AgentConfig = { ...agentConfig, features: { ...agentConfig.features, mcp: false } };
    expect(build(modules(fiveKinds), off).mcpTools).toEqual([]);
  });
});

describe("topic keywords", () => {
  it("are the config's list followed by words of three or more characters from the content", () => {
    const keywords = build(modules(fiveKinds)).topicKeywords;
    expect(keywords.slice(0, agentConfig.gate.topicKeywords.length)).toEqual(
      agentConfig.gate.topicKeywords,
    );
    for (const word of ["event", "driven", "systems", "checkout", "rebuild", "commerce"]) {
      expect(keywords, word).toContain(word);
    }
    // "Tech lead" splits into words already in the config's list, and nothing is repeated.
    expect(new Set(keywords).size).toBe(keywords.length);
    expect(keywords.every((word) => word === word.toLowerCase())).toBe(true);
    expect(keywords.slice(agentConfig.gate.topicKeywords.length).every((w) => w.length >= 3)).toBe(
      true,
    );
  });

  // The gate compares against NFKC-normalised words, so a content word in a compatibility form must
  // be normalised to match.
  it("are normalised as the gate normalises a question: NFKC, invisible characters dropped", () => {
    const folded = {
      ...valid.project,
      title: "Ｋａｆｋａ re\u00ADplay",
      tags: ["ﬁnance", "Ⅻ-scale"],
    };
    const keywords = build(
      modules({ ...fiveKinds, "/content/projects/checkout.ts": folded }),
    ).topicKeywords;
    for (const word of ["kafka", "replay", "finance", "xii", "scale"]) {
      expect(keywords, word).toContain(word);
    }
    for (const word of ["ｋａｆｋａ", "re\u00ADplay", "ﬁnance"]) {
      expect(keywords, word).not.toContain(word);
    }
  });

  it("take a role's company, so a visitor can ask about it", () => {
    const { topicKeywords } = build(
      modules({
        ...fiveKinds,
        "/content/roles/tech-lead.ts": { ...valid.role, company: "Northwind Ferries" },
      }),
    );
    expect(topicKeywords).toContain("northwind");
  });

  it("leave out function words, so 'and' or 'use' never makes a question on-topic", () => {
    expect(registry.topicKeywords).toContain("claude");
    for (const word of ["and", "use", "the", "for", "with"]) {
      expect(registry.topicKeywords, word).not.toContain(word);
    }
    const words = "what is the capital of france and spain".split(" ");
    expect(words.filter((word) => registry.topicKeywords.includes(word))).toEqual([]);
  });

  it("widen with the real content", () => {
    for (const word of ["postgresql", "migration", "storefronts", "engineer", "docker"]) {
      expect(registry.topicKeywords, word).toContain(word);
    }
  });
});

describe("context-card captions", () => {
  it("quote the model's limits and the built tool count, so they cannot drift", () => {
    const caption = (id: string) =>
      agentConfig.contextCards.find((card) => card.id === id)?.caption;
    const { maxPromptChars, maxSteps, maxOutputTokens } = agentConfig.model;
    expect(caption("question")).toBe(`≤ ${maxPromptChars} chars · no history`);
    expect(caption("tools")).toBe(`${registry.modelTools.length} tools · JSON schemas`);
    expect(caption("limits")).toBe(
      `step 0 / ${maxSteps} · ${maxOutputTokens.toLocaleString("en-US")} tokens out`,
    );
  });
});
