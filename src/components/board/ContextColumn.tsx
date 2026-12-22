import type { ReactNode } from "react";
import { registry } from "@/lib/content/registry";
import { ContextCardState } from "./ContextCardState";

export function ContextColumn(): ReactNode {
  const { config } = registry;
  return (
    <section className="ctx" data-region="context" aria-label={config.ui.context.label}>
      <div className="col-h type-mono-badge">
        <h2>{config.ui.context.title}</h2>
        <span>{config.ui.context.note}</span>
      </div>
      {config.contextCards.map((card) => (
        <ContextCardState key={card.id} card={card} />
      ))}
    </section>
  );
}
