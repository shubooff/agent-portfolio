import type { ReactNode } from "react";
import { registry } from "@/lib/content/registry";
import { ToolCardState } from "./ToolCardState";

export function ToolColumn(): ReactNode {
  const { config } = registry;
  return (
    <section className="tools" data-region="tools" aria-label={config.ui.tools.label}>
      <div className="col-h type-mono-badge">
        <h2>{config.ui.tools.title}</h2>
        <span>{config.ui.tools.note}</span>
      </div>
      {config.tools.map((tool) => (
        <ToolCardState key={tool.name} tool={tool} mcpTag={config.ui.mcp.tag} />
      ))}
    </section>
  );
}
