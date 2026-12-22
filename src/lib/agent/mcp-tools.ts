import type {
  CallToolResult,
  StandardSchemaWithJSON,
  ToolAnnotations,
} from "@modelcontextprotocol/server";
import { registry as defaultRegistry, type Registry } from "@/lib/content/registry";
import { toolSchemas, type ToolName } from "@/lib/schema";
import { logError } from "./log";
import { resultFacts } from "./results";
import { getAbout, getLab, getProjects, getRoles, getSkills } from "./tools";

// The MCP server's tools, with titles, descriptions and input schemas from the same sources as the
// live model's tools, so the two cannot drift.
//
// Only read tools are served. `draft_contact` is refused by the config schema and again by
// `mcpTools()`, so a machine client cannot even draft a message.

export type McpToolMeta = {
  readonly title: string;
  readonly description: string;
  readonly inputSchema: StandardSchemaWithJSON;
  readonly annotations: ToolAnnotations;
};

export type McpTool = {
  readonly name: ToolName;
  readonly meta: McpToolMeta;
  readonly run: (input: unknown) => Promise<CallToolResult>;
};

type ReadTool = (input: unknown) => Promise<unknown>;

// The type names every read tool, so one added without a function does not compile.
const READ_TOOLS: Readonly<Record<Exclude<ToolName, "draft_contact">, ReadTool>> = {
  get_about: (input) => getAbout(toolSchemas.get_about.input.parse(input)),
  get_skills: (input) => getSkills(toolSchemas.get_skills.input.parse(input)),
  get_projects: (input) => getProjects(toolSchemas.get_projects.input.parse(input)),
  get_roles: (input) => getRoles(toolSchemas.get_roles.input.parse(input)),
  get_lab: (input) => getLab(toolSchemas.get_lab.input.parse(input)),
};

const READ_ONLY: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

// What a client reads when a tool throws. It says nothing about the error, so no message, path or
// stack leaves the server.
export function toolFailure(name: ToolName): string {
  return `${name} failed on the server. Nothing about the error is returned.`;
}

/**
 * The text a call returns: a summary line, then the output as formatted JSON. Null when the output
 * does not match the tool's schema.
 */
export function mcpText(name: ToolName, output: unknown): string | null {
  const facts = resultFacts(name, output);
  if (facts === null) return null;
  return `${name} · ${facts.summary}\n${JSON.stringify(output, null, 2)}`;
}

function entry(name: ToolName, reg: Registry, read: ReadTool): McpTool {
  const config = reg.tools.find((tool) => tool.name === name);
  if (config === undefined) throw new Error(`no config entry for MCP tool '${name}'`);
  return {
    name,
    meta: {
      title: config.title,
      description: config.description,
      inputSchema: toolSchemas[name].input,
      annotations: READ_ONLY,
    },
    run: async (input) => {
      try {
        const text = mcpText(name, await read(input));
        if (text === null) throw new Error("the output does not parse with its schema");
        return { content: [{ type: "text", text }] };
      } catch (cause) {
        logError("api/mcp", `${name} failed`, cause);
        return { content: [{ type: "text", text: toolFailure(name) }], isError: true };
      }
    },
  };
}

/** The tools the MCP server serves, in the registry's order. */
export function mcpTools(reg: Registry = defaultRegistry): readonly McpTool[] {
  return reg.mcpTools.map((name) => {
    if (name === "draft_contact") {
      throw new Error("draft_contact is never served over MCP");
    }
    // A registry built without the config's schema could still name a tool the table lacks.
    const read: ReadTool | undefined = READ_TOOLS[name];
    if (read === undefined) throw new Error(`MCP tool '${name}' has no read implementation`);
    return entry(name, reg, read);
  });
}
