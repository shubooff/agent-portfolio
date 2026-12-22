"use client";

import { type ReactNode, useRef } from "react";
import type { AgentConfig } from "@/lib/schema";
import { useSkipRun } from "@/components/replay/RunPlayer";
import { useStageTyping, useTyped } from "@/lib/replay/stage-store";
import {
  useLoop,
  useMeter,
  useRunSnapshot,
  useRunStatus,
  useRunTransition,
  useStepCounter,
  useThinkLine,
} from "@/lib/run/store";
import { tabOfRun } from "@/lib/ui/drawer";
import { useRequestDrawer } from "@/lib/ui/store";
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
  const animated = typing && status === "running";
  const thinkShown = useTyped(think, animated);
  const skip = useSkipRun();
  const requestDrawer = useRequestDrawer();
  const getRun = useRunSnapshot();
  const skipRef = useRef<HTMLButtonElement>(null);
  // Focus goes to the drawer's tab, because the button goes away.
  const onSkip = (): void => {
    requestDrawer(tabOfRun(getRun()), null);
    skip();
  };
  // The same when the run ends by itself under a focused button. A pending draft takes the focus.
  useRunTransition((next, previous) => {
    if (previous.status !== "running") return;
    if (next.status !== "finished" && next.status !== "error") return;
    if (skipRef.current !== null && skipRef.current === document.activeElement) {
      requestDrawer(tabOfRun(next), null);
    }
  });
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
      onSkip={animated ? onSkip : undefined}
      skipRef={skipRef}
    />
  );
}
