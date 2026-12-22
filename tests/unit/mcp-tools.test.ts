import { describe, expect, it, vi } from "vitest";
import agentConfig from "../sample-site/agent.config";
import { mcpText, mcpTools, toolFailure } from "../../src/lib/agent/mcp-tools";
import { buildRegistry } from "../../src/lib/content/build";
import { parseContentEntries } from "../../src/lib/content/load";
import { contentModules } from "@/lib/content/site";
import { registry } from "../../src/lib/content/registry";
import { type AgentConfig, type ToolName, toolSchemas } from "../../src/lib/schema";

// A valid input per served tool: the featured MCP query's own for its tool, {} for the rest.
function inputFor(name: ToolName): unknown {
  const query = registry.featured.find((candidate) => candidate.mcp?.tool === name);
  return query?.mcp?.input ?? {};
}

function textOf(result: Awaited<ReturnType<ReturnType<typeof mcpTools>[number]["run"]>>): string {
  const [block] = result.content;
  if (block?.type !== "text") throw new Error("expected one text block");
  return block.text;
}

describe("which tools the MCP server serves", () => {
  it("serves the registry's mcpTools, in order, and nothing else", () => {
    expect(mcpTools().map((tool) => tool.name)).toEqual(registry.mcpTools);
    expect(registry.mcpTools).toEqual([
      "get_about",
      "get_skills",
      "get_projects",
      "get_roles",
      "get_lab",
    ]);
  });

  it("never serves draft_contact", () => {
    const names = mcpTools().map((tool) => tool.name);
    expect(names).not.toContain("draft_contact");
  });

  it("serves nothing while features.mcp is off", () => {
    const off: AgentConfig = { ...agentConfig, features: { ...agentConfig.features, mcp: false } };
    const reg = buildRegistry(off, parseContentEntries(contentModules));
    expect(mcpTools(reg)).toEqual([]);
  });

  it("refuses to build a server that would serve draft_contact or a tool with no implementation", () => {
    expect(() => mcpTools({ ...registry, mcpTools: ["draft_contact"] })).toThrow(/never served/);
    // A name outside ToolName, as only a registry built past the config's schema could hold.
    const unknown = "inspect_github" as ToolName;
    expect(() => mcpTools({ ...registry, mcpTools: [unknown] })).toThrow(/no read implementation/);
  });

  it("takes each tool's title and description from the config and its input schema from toolSchemas", () => {
    for (const tool of mcpTools()) {
      const config = agentConfig.tools.find((entry) => entry.name === tool.name);
      expect(tool.meta.title).toBe(config?.title);
      expect(tool.meta.description).toBe(config?.description);
      expect(tool.meta.inputSchema).toBe(toolSchemas[tool.name].input);
      expect(tool.meta.annotations).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
    }
  });
});

describe("what a call returns", () => {
  it("is a first line naming the tool and its summary, then JSON its output schema parses", async () => {
    for (const tool of mcpTools()) {
      const result = await tool.run(inputFor(tool.name));
      expect(result.isError, tool.name).toBeUndefined();
      const text = textOf(result);
      const newline = text.indexOf("\n");
      const [first, json] = [text.slice(0, newline), text.slice(newline + 1)];
      expect(first.startsWith(`${tool.name} · `), first).toBe(true);
      const parsed = toolSchemas[tool.name].output.safeParse(JSON.parse(json));
      expect(parsed.success, tool.name).toBe(true);
      expect(json, tool.name).toContain('"sample": false');
      expect(json, tool.name).not.toContain('"sample": true');
    }
  });

  it("answers the featured MCP query with its area's skills", async () => {
    const query = registry.featured.find((candidate) => candidate.source === "mcp");
    const tool = mcpTools().find((candidate) => candidate.name === query?.mcp?.tool);
    if (query?.mcp === undefined || tool === undefined) throw new Error("no MCP query");
    const text = textOf(await tool.run(query.mcp.input));
    const area = registry.skills.find((skill) => skill.area === query.mcp?.input.area);
    expect(text.split("\n")[0]).toBe(
      `${tool.name} · 1 area · ${String(area?.items.length)} skills`,
    );
  });

  // The server runs the agent's own get_skills, so an area is matched the same way for both. A word
  // that matches nothing is an empty answer, not an error.
  it("finds get_skills's area by a word of it or a skill's name, and answers an unrelated word with no area", async () => {
    const tool = mcpTools().find((candidate) => candidate.name === "get_skills");
    if (tool === undefined) throw new Error("get_skills is not served");
    const ai = await tool.run({ area: "AI" });
    expect(ai.isError).toBeUndefined();
    const aiSystems = registry.skills.find((skill) => skill.id === "skill-ai-systems");
    expect(textOf(ai).split("\n")[0]).toBe(
      `get_skills · 1 area · ${String(aiSystems?.items.length)} skills`,
    );
    expect(textOf(ai)).toContain('"id": "skill-ai-systems"');
    const graphql = await tool.run({ area: "GraphQL" });
    expect(graphql.isError).toBeUndefined();
    expect(textOf(graphql)).toContain('"id": "skill-backend"');
    expect(textOf(graphql).split("\n")[0]).toMatch(/^get_skills · 1 area · /);
    const none = await tool.run({ area: "Cooking" });
    expect(none.isError).toBeUndefined();
    expect(JSON.parse(textOf(none).slice(textOf(none).indexOf("\n") + 1))).toEqual({
      skills: [],
      itemCount: 0,
    });
  });

  it("returns a short message and no detail of the error when a tool throws", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const tool of mcpTools()) {
      // The SDK validates arguments first. This covers a bad call that reaches the tool anyway.
      const result = await tool.run({ unexpected: "x".repeat(500) });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toBe(toolFailure(tool.name));
      expect(textOf(result)).not.toMatch(/at |unexpected|Zod|\.ts/);
    }
    // The log names the tool and the error's class, never its message.
    expect(logged.mock.calls.map((call) => String(call[0]))).toEqual(
      registry.mcpTools.map((name) => `[api/mcp] ${name} failed (ZodError)`),
    );
    logged.mockRestore();
  });

  it("gives no text for an output its schema refuses", () => {
    expect(mcpText("get_skills", { skills: [], itemCount: 3 })).toBeNull();
  });
});
