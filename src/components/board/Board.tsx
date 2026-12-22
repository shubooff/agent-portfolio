import type { ReactNode } from "react";
import { AskRegion } from "@/components/ask/AskRegion";
import { Drawer } from "@/components/drawer/Drawer";
import { CONTACT_PATH } from "@/lib/contact/endpoint";
import { registry } from "@/lib/content/registry";
import { loopWords } from "@/lib/run/announce";
import { AgentCard } from "./AgentCard";
import { ContextColumn } from "./ContextColumn";
import { GateCard } from "./GateCard";
import { LiveRegion } from "./LiveRegion";
import { RunAttributes } from "./RunAttributes";
import { TimelineCard } from "./TimelineCard";
import { ToolColumn } from "./ToolColumn";
import { Wires } from "./Wires";

// The board, server-rendered at rest. The islands inside it fill in the run's state after
// hydration. `stateRoute` says whether this is a test build, which allows the `?state=` and
// `?live=` overrides.
export function Board(props: { stateRoute: boolean }): ReactNode {
  const { features, ui, contextCards, tools } = registry.config;
  return (
    <RunAttributes>
      <h1 className="sr-only">{registry.config.identity.name}</h1>
      <Wires
        contextKeys={contextCards.map((card) => card.id)}
        tools={tools.map((tool) => tool.name)}
        words={ui.tickets}
        stateRoute={props.stateRoute}
        heartbeat={features.idleHeartbeat}
      />
      <ContextColumn />
      <div className="mid">
        <AskRegion stateRoute={props.stateRoute} />
        <GateCard />
        <AgentCard />
        <TimelineCard />
      </div>
      <ToolColumn />
      {/* The draft card posts here once the visitor approves. */}
      <Drawer contactTarget={CONTACT_PATH} />
      <LiveRegion words={{ loop: loopWords(ui.agent.loop), approval: ui.live.approval }} />
    </RunAttributes>
  );
}
