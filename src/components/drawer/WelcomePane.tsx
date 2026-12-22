import type { ReactNode } from "react";
import { registry } from "@/lib/content/registry";

// The Answer tab before any run.
export function WelcomePane(): ReactNode {
  const { config, featured } = registry;
  const { welcome } = config.ui;
  return (
    <>
      <div className="ans-k type-mono-badge">{welcome.kicker}</div>
      <h2 className="ans-t type-display">{welcome.title}</h2>
      <p className="ans-line type-body-answer">{welcome.line}</p>
      <div className="cards">
        {welcome.cards.map((card) => (
          <div className="card" key={card.title}>
            <div className="card__k type-mono-badge">
              <span>{card.kicker}</span>
            </div>
            <h3 className="type-card-title">{card.title}</h3>
            <p className="type-card-text">{card.text}</p>
          </div>
        ))}
      </div>
      <div className="follow">
        <span className="type-mono-badge">{welcome.startLabel}</span>
        {welcome.start.map((id) => (
          <button className="chip type-chip" type="button" key={id} data-chip-id={id}>
            {featured.find((query) => query.id === id)?.chip}
          </button>
        ))}
      </div>
    </>
  );
}
