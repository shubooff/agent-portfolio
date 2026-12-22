import type { ReactNode } from "react";
import { registry } from "@/lib/content/registry";
import { RunTimeline } from "./RunTimeline";

export function TimelineCard(): ReactNode {
  return <RunTimeline ui={registry.config.ui.timeline} />;
}
