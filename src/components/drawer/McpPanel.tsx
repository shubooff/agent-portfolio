import type { ReactNode } from "react";
import { siteOrigin } from "@/env";
import { mcpRows, mcpSnippet } from "@/lib/content/mcp-snippet";
import { playableQueries } from "@/lib/content/playable";
import { registry } from "@/lib/content/registry";
import { CopyButton } from "./CopyButton";
import { McpReplay } from "./McpReplay";

// The MCP tab. The install command is printed only when the build knows the site's origin. The rows
// come from the list the server really serves, so they cannot claim a tool it does not.
export function McpPanel(): ReactNode {
  const { config, mcpTools } = registry;
  const { mcp } = config.ui;
  const origin = siteOrigin();
  const snippet = origin === null ? null : mcpSnippet(config.mcp.name, origin);
  const replay = playableQueries().find((query) => query.source === "mcp");
  return (
    <>
      <div className="ans-k type-mono-badge">{mcp.kicker}</div>
      <h2 className="ans-t type-display">{mcp.title}</h2>
      <p className="ans-line type-body-answer">{mcp.line}</p>
      {snippet === null ? (
        <p className="ans-line type-body-answer">{mcp.noOrigin}</p>
      ) : (
        <div className="snip">
          <code className="type-mono-code">{snippet}</code>
          <CopyButton text={snippet} label={mcp.copy} done={mcp.copied} />
        </div>
      )}
      <div className="mrows">
        {mcpRows(config.tools, mcpTools).map((row) => [
          <span key={`${row.name}-name`}>{row.name}</span>,
          <span key={`${row.name}-what`}>{row.returns}</span>,
          <span key={`${row.name}-mcp`}>{mcp.exposure[row.exposure]}</span>,
        ])}
      </div>
      {replay === undefined ? null : <McpReplay queryId={replay.id} words={mcp} />}
    </>
  );
}
