import { createMcpHandler } from "mcp-handler";
import { cappedMcp } from "@/lib/agent/mcp-request";
import { mcpTools } from "@/lib/agent/mcp-tools";
import { registry } from "@/lib/content/registry";
import { siteVersion } from "@/lib/release";

// The public MCP server: stateless Streamable HTTP over the registry's read tools. `draft_contact`
// is never served, and no call reaches a model, the network or a secret.
//
// `maxSubscriptions: 0` refuses `subscriptions/listen` because this server has nothing to notify.

export const runtime = "nodejs";
export const maxDuration = 30;

// Built at module load, because `mcp-handler` calls the callback below for every request. A config
// that would serve a wrong tool then fails `next build` instead of every request.
const tools = mcpTools();

const handler = cappedMcp(
  createMcpHandler(
    (server) => {
      for (const tool of tools) server.registerTool(tool.name, tool.meta, tool.run);
    },
    {
      serverInfo: { name: registry.config.mcp.name, version: siteVersion },
      maxSubscriptions: 0,
      telemetry: false,
    },
  ),
);

// Every method goes to the handler, which answers all but POST with a 405 marked `no-store` and
// `nosniff`. Next.js's own answers to a method not exported here carry neither. No CORS headers are
// set, so a preflight fails.
export {
  handler as GET,
  handler as POST,
  handler as PUT,
  handler as DELETE,
  handler as PATCH,
  handler as OPTIONS,
};
