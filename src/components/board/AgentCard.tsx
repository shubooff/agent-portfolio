import type { ReactNode } from "react";
import { registry } from "@/lib/content/registry";
import { LoopState } from "./LoopState";

export function AgentCard(): ReactNode {
  const { model, ui } = registry.config;
  return <LoopState ui={ui.agent} model={model.id} />;
}
