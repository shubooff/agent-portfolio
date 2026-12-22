import { describe, expect, it } from "vitest";
import agentConfig from "../sample-site/agent.config";
import { buildRegistry, type Registry } from "../../src/lib/content/build";
import { parseContentEntries } from "../../src/lib/content/load";
import {
  llmsTxt,
  markdownView,
  SAMPLE_MARK,
  type MachineAccess,
} from "../../src/lib/content/machine-text";
import { registry } from "../../src/lib/content/registry";
import type { AgentConfig } from "../../src/lib/schema";
import * as valid from "./helpers/schema-fixtures";

// The snapshots are committed: a content change updates them in the same pull request.

const LOCAL: MachineAccess = { origin: null };
const SERVED: MachineAccess = { origin: "https://agent.example.com" };

// The least content that builds: a skill's proof must name a project that exists.
const MINIMAL = {
  "/content/about.ts": valid.about,
  "/content/skills/a.ts": valid.skill,
  "/content/projects/p.ts": valid.project,
} as const;

function build(entries: Readonly<Record<string, unknown>>, config: AgentConfig): Registry {
  const modules = Object.fromEntries(
    Object.entries(entries).map(([path, item]) => [path, { default: item }]),
  );
  return buildRegistry(config, parseContentEntries(modules));
}

// Every id a reader can cite: each item, each principle and the content's own order.
function contentIds(from: Registry): string[] {
  return [...from.items.map((item) => item.id), ...from.about.principles.map((p) => p.id)].filter(
    (id) => id !== "about",
  );
}

function linesWith(text: string, needle: string): string[] {
  return text.split("\n").filter((line) => line.includes(needle));
}

describe("llms.txt", () => {
  const text = llmsTxt(registry, LOCAL);

  it("matches the committed snapshot", async () => {
    await expect(text).toMatchFileSnapshot("__snapshots__/llms.txt");
  });

  it("is the same bytes on every call", () => {
    expect(llmsTxt(registry, LOCAL)).toBe(text);
  });

  it("has a line for every item id, and every sample item's line ends with the marker", () => {
    for (const id of contentIds(registry)) {
      const lines = linesWith(text, `[${id}]`);
      expect(lines, id).toHaveLength(1);
      const entry = registry.byId(id);
      const sample =
        entry?.kind === "item"
          ? entry.item.sample
          : entry?.kind === "principle"
            ? entry.about.sample
            : false;
      expect(lines[0]?.endsWith(SAMPLE_MARK) ?? false, id).toBe(sample);
    }
  });

  it("keeps the order of sections", () => {
    const headings = text.split("\n").filter((line) => /^#{1,2} /.test(line));
    expect(headings).toEqual([
      `# ${agentConfig.identity.name}`,
      "## Links",
      "## About",
      "## Skills",
      "## Projects",
      "## Roles",
      "## Lab",
      "## Machine access",
    ]);
    expect(text).toContain(`> ${agentConfig.identity.summary}`);
  });

  it("links every configured link, and the source of this site", () => {
    for (const link of agentConfig.links) expect(text).toContain(`(${link.href})`);
    expect(text).toContain("Source of this site");
  });

  it("names no endpoint as served when the build had no MCP route, and no host without an origin", () => {
    expect(text).toContain("- MCP server (Streamable HTTP, read only): /api/mcp");
    expect(text).not.toMatch(/https?:\/\/[^\s)]*\/(api\/mcp|resume)/);
    expect(text).toContain("`Accept: text/markdown`");
  });

  it("names the endpoint with the origin and the exposed tools once the route is built", () => {
    const served = llmsTxt(registry, SERVED);
    expect(served).toContain(
      `https://agent.example.com/api/mcp · tools: ${registry.mcpTools.join(", ")}`,
    );
    expect(served).toContain("https://agent.example.com/resume");
    for (const tool of agentConfig.tools) {
      if (!registry.mcpTools.includes(tool.name)) {
        expect(linesWith(served, "MCP server")[0], tool.name).not.toContain(tool.name);
      }
    }
  });

  it("says the MCP server is off when the config switches it off", () => {
    const off = build(MINIMAL, {
      ...valid.config,
      features: { ...valid.config.features, mcp: false },
    });
    expect(llmsTxt(off, SERVED)).toContain("- MCP server: off.");
  });

  it("lists lab items once there are any, and says so when there are none", () => {
    // The committed content has lab items: each has its line, unmarked.
    expect(text).not.toContain("Nothing yet.");
    for (const item of registry.lab) {
      expect(linesWith(text, `[${item.id}]`)[0]).toBe(
        `- [${item.id}] ${item.title} · ${item.status} · ${item.summary}${item.href === null ? "" : ` · ${item.href}`}`,
      );
    }
    expect(llmsTxt(build(MINIMAL, valid.config), LOCAL)).toContain("## Lab\n\nNothing yet.\n");
    const withLab = build(
      {
        "/content/about.ts": valid.about,
        "/content/skills/a.ts": valid.skill,
        "/content/projects/p.ts": valid.project,
        "/content/roles/r.ts": valid.role,
        "/content/lab/l.ts": valid.lab,
      },
      valid.config,
    );
    const lab = llmsTxt(withLab, LOCAL);
    expect(lab).not.toContain("Nothing yet.");
    expect(linesWith(lab, `[${valid.lab.id}]`)[0]).toBe(
      `- [${valid.lab.id}] ${valid.lab.title} · ${valid.lab.status} · ${valid.lab.summary}${SAMPLE_MARK}`,
    );
  });

  it("gives a project's years and links and a role's company, in both texts", () => {
    const from = build(
      {
        ...MINIMAL,
        "/content/projects/p.ts": {
          ...valid.project,
          period: { from: "2023", to: null },
          links: [{ label: "Website", href: "https://shop.example.com/a_(b) c" }],
        },
        "/content/roles/r.ts": { ...valid.role, company: "Example | AG" },
      },
      valid.config,
    );
    const { present } = valid.config.ui.answer;
    const link = "[Website](https://shop.example.com/a_%28b%29%20c)";
    const plain = llmsTxt(from, LOCAL);
    expect(plain).toContain(`- Years: 2023–${present}\n`);
    expect(plain).toContain(`- Links: ${link}\n`);
    expect(plain).toContain(`${valid.role.title} · Example | AG · 2022–${present} · `);
    const markdown = markdownView(from);
    expect(markdown).toContain(` · 2023–${present}\n`);
    expect(markdown).toContain(`Links: ${link}\n`);
    expect(markdown).toContain(`| Example \\| AG | 2022–${present} |`);
  });

  it("drops the marker and the note when nothing is a sample", () => {
    const real = build(
      {
        "/content/about.ts": { ...valid.about, sample: false },
        "/content/skills/a.ts": { ...valid.skill, sample: false },
        "/content/projects/p.ts": { ...valid.project, sample: false },
      },
      { ...valid.config, identity: { ...valid.config.identity, sample: false } },
    );
    expect(real.hasSamples).toBe(false);
    expect(llmsTxt(real, LOCAL)).not.toContain("SAMPLE");
    expect(markdownView(real)).not.toContain("SAMPLE");
  });
});

describe("the Markdown view of /", () => {
  const text = markdownView(registry);

  it("matches the committed snapshot", async () => {
    await expect(text).toMatchFileSnapshot("__snapshots__/markdown-view.md");
  });

  it("starts with the identity and lists the featured questions a visitor can ask", () => {
    expect(
      text.startsWith(`# ${agentConfig.identity.name}\n\n> ${agentConfig.identity.summary}`),
    ).toBe(true);
    for (const query of agentConfig.featuredQueries) {
      if (query.source === "web") expect(text).toContain(`- ${query.prompt}\n`);
      else expect(text).not.toContain(query.prompt);
    }
  });

  it("carries every item id, unmarked while nothing is a sample, and every project's detail", () => {
    for (const id of contentIds(registry)) {
      expect(linesWith(text, `[${id}]`), id).toHaveLength(1);
      expect(linesWith(text, `[${id}]`)[0], id).not.toContain(SAMPLE_MARK);
    }
    expect(text).not.toContain("SAMPLE");
    for (const project of registry.projects) expect(text).toContain(project.detail);
  });

  it("draws each skill area as a table, and keeps a pipe inside its cell", () => {
    for (const skill of registry.skills) {
      for (const item of skill.items) expect(text).toContain(`| ${item.name} | ${item.level} |`);
    }
    const piped = build(
      {
        ...MINIMAL,
        "/content/skills/a.ts": {
          ...valid.skill,
          items: [{ name: "C | D", level: "strong" }],
        },
      },
      valid.config,
    );
    expect(markdownView(piped)).toContain("| C \\| D | strong |");
  });

  it("has no machine-access section: that is /llms.txt's", () => {
    expect(text).not.toContain("## Machine access");
    expect(text).not.toContain("## Links");
  });
});
