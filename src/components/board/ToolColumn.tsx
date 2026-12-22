import type { ReactNode } from "react";
import { playableQueries } from "@/lib/content/playable";
import { registry } from "@/lib/content/registry";
import type { ToolName } from "@/lib/schema";
import { ToolCardState } from "./ToolCardState";

// Where the résumé shows what a tool returns, for a card whose question has no recorded run.
const RESUME_SECTION: Readonly<Partial<Record<ToolName, string>>> = {
  get_about: "/resume#cv-about",
  get_skills: "/resume#cv-skills",
  get_projects: "/resume#cv-projects",
  get_roles: "/resume#cv-roles",
  get_lab: "/resume#cv-lab",
};

export function ToolColumn(): ReactNode {
  const { config } = registry;
  const playable = new Set(playableQueries().map((query) => query.id));
  return (
    <section className="tools" data-region="tools" aria-label={config.ui.tools.label}>
      <div className="col-h type-mono-badge">
        <h2>{config.ui.tools.title}</h2>
        <span>{config.ui.tools.note}</span>
      </div>
      {config.tools.map((tool) => (
        <ToolCardState
          key={tool.name}
          tool={tool}
          mcpTag={config.ui.mcp.tag}
          section={
            tool.query === null || playable.has(tool.query)
              ? null
              : (RESUME_SECTION[tool.name] ?? null)
          }
        />
      ))}
    </section>
  );
}
