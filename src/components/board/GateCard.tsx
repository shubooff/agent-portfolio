import type { ReactNode } from "react";
import { registry } from "@/lib/content/registry";
import { GateState } from "./GateState";

// Only the label and the checks cross to the client. The gate's injection phrases and topic
// keywords stay on the server.
export function GateCard(): ReactNode {
  const { label, checks } = registry.config.gate;
  return <GateState gate={{ label, checks }} />;
}
