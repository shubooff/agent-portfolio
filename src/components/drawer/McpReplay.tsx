"use client";

import type { ReactNode } from "react";
import { usePlayQuery } from "@/components/replay/RunPlayer";
import { mcpCallText } from "@/lib/content/mcp-snippet";
import { useMcpCall } from "@/lib/run/store";
import type { AgentConfig } from "@/lib/schema";

// Plays the featured MCP query as a replay and shows its recorded call. The call is hidden unless
// the current run came over MCP.
export function McpReplay(props: {
  readonly queryId: string;
  readonly words: AgentConfig["ui"]["mcp"];
}): ReactNode {
  const play = usePlayQuery();
  const call = useMcpCall();
  return (
    <>
      <div className="btns">
        <button className="btn type-label" type="button" onClick={() => play(props.queryId)}>
          {props.words.replay}
        </button>
      </div>
      <pre className="json type-mono-json" id="mcp-out" hidden={call === null}>
        {call === null ? null : mcpCallText(call, props.words)}
      </pre>
    </>
  );
}
