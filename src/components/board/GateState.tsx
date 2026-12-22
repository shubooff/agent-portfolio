"use client";

import type { ReactNode } from "react";
import { useGate } from "@/lib/run/store";
import { useUi } from "@/lib/ui/store";
import { type GateConfig, GateView } from "./card-views";

// The ask text belongs to the UI store. It is passed to the selector and never stored in the run.
export function GateState(props: { readonly gate: GateConfig }): ReactNode {
  const askText = useUi((ui) => ui.askText);
  const askUnknown = useUi((ui) => ui.askUnknown);
  const view = useGate(askText, askUnknown);
  return <GateView gate={props.gate} view={view} />;
}
