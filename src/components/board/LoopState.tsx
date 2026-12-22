"use client";

import type { ReactNode } from "react";
import type { AgentConfig } from "@/lib/schema";
import { useStageTyping, useTyped } from "@/lib/replay/stage-store";
import { useLoop, useMeter, useRunStatus, useStepCounter, useThinkLine } from "@/lib/run/store";
import { AgentCardView } from "./card-views";

// The agent card's island. During a run the think line shows only text the model wrote in the
// current step, never a canned phrase. It shows the idle sentence before a run and the message
// after a failed one.
export function LoopState(props: {
  readonly ui: AgentConfig["ui"]["agent"];
  readonly model: string;
}): ReactNode {
  const { plan, call, read, answer } = useLoop();
  const round = useStepCounter();
  const meter = useMeter();
  const think = useThinkLine(props.ui.idle);
  const typing = useStageTyping();
  const status = useRunStatus();
  const thinkShown = useTyped(think, typing && status === "running");
  return (
    <AgentCardView
      ui={props.ui}
      model={props.model}
      view={{
        steps: { plan, call, read, answer },
        round,
        think,
        thinkShown,
        meter,
      }}
    />
  );
}
