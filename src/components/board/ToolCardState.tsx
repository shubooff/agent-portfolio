"use client";

import type { ReactNode } from "react";
import type { ToolConfig } from "@/lib/schema";
import { useToolCard } from "@/lib/run/store";
import { usePlayQuery } from "@/components/replay/RunPlayer";
import { ToolCardView } from "./card-views";

// One tool card's island. Activating the card plays the featured query the config attaches to the
// tool, or opens the résumé section when that query has no recorded run. A `later` tool has neither.
export function ToolCardState(props: {
  readonly tool: ToolConfig;
  readonly mcpTag: string;
  readonly section: string | null;
}): ReactNode {
  const view = useToolCard(props.tool.name);
  const playQuery = usePlayQuery();
  const { query } = props.tool;
  const onPlay =
    query === null || props.tool.status === "later"
      ? undefined
      : () => {
          playQuery(query);
        };
  return (
    <ToolCardView
      tool={props.tool}
      mcpTag={props.mcpTag}
      view={view}
      onPlay={onPlay}
      section={props.section}
    />
  );
}
