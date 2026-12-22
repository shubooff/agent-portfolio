import type { CallState } from "@/lib/run/state";
import type { AgentConfig, ToolName } from "@/lib/schema";

// Where the MCP server is mounted.
export const MCP_PATH = "/api/mcp";

// The install command for Claude Code.
export function mcpSnippet(name: string, origin: string): string {
  return `claude mcp add --transport http ${name} ${origin}${MCP_PATH}`;
}

export type McpRow = {
  readonly name: ToolName;
  readonly returns: string;
  readonly exposure: AgentConfig["tools"][number]["mcp"];
};

// One row per configured tool. A tool reads `exposed` only when the server serves it, so the tab
// cannot disagree with the server.
export function mcpRows(
  tools: AgentConfig["tools"],
  served: readonly ToolName[],
): readonly McpRow[] {
  return tools.map((tool) => ({
    name: tool.name,
    returns: tool.returns,
    exposure: served.includes(tool.name) ? "exposed" : tool.mcp === "later" ? "later" : "never",
  }));
}

type McpWords = AgentConfig["ui"]["mcp"];

export type McpCallView = Pick<
  CallState,
  "tool" | "input" | "status" | "summary" | "itemCount" | "sourceIds" | "durationMs" | "message"
>;

// The recorded call as the tab prints it, from the call's own fields. A trace holds no JSON-RPC
// envelope or result body, so none is printed.
export function mcpCallText(call: McpCallView, words: McpWords): string {
  const request = `${words.request} · ${words.method} ${call.tool}\n${json(call.input)}`;
  if (call.status === "done") {
    const reply = {
      summary: call.summary,
      itemCount: call.itemCount,
      sourceIds: call.sourceIds,
      durationMs: call.durationMs,
    };
    return `${request}\n\n${words.response}\n${json(reply)}`;
  }
  if (call.status === "error") {
    const reply = { message: call.message, durationMs: call.durationMs };
    return `${request}\n\n${words.response}\n${json(reply)}`;
  }
  return request;
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? "null";
}
