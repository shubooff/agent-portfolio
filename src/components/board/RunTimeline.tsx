"use client";

import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { displayMs, measuredAt } from "@/lib/replay/stage";
import { useStageSnapshot } from "@/lib/replay/stage-store";
import { useLanes } from "@/lib/run/store";
import { atStage, drawTimeline } from "@/lib/run/timeline";
import { scrollBoxOf, scrollsByKeyboard } from "@/lib/ui/scroll-region";
import type { AgentConfig } from "@/lib/schema";
import { TimelineView } from "./TimelineView";

// The run timeline's island. While a paced run plays, the stage clock supplies a display time
// between the last released event and the next, and never past the next.
//
// The lanes are a tab stop only while they scroll, so they are measured when the rows change and
// when the box resizes. The bars are never measured: CSS positions them.
export function RunTimeline(props: { readonly ui: AgentConfig["ui"]["timeline"] }): ReactNode {
  const stage = useStageSnapshot();
  const timeline = useLanes(stage.pacing);
  const clock = stage.clock;
  const shownMs = clock === null ? null : displayMs(timeline.nowMs, clock, stage.ms);
  const shown =
    clock === null || shownMs === null ? null : { ms: shownMs, atMs: measuredAt(clock, shownMs) };
  const view = drawTimeline(atStage(timeline, shown), props.ui.idle);
  const rows = view.empty ? 0 : view.rows.length;
  const lanesRef = useRef<HTMLElement>(null);
  const [focusable, setFocusable] = useState(false);
  useLayoutEffect(() => {
    const lanes = lanesRef.current;
    if (lanes === null) return undefined;
    // Lanes that hold focus keep their tab stop until focus leaves them, so a resize that stops
    // them scrolling never drops focus to the body. With no rows they are never a tab stop.
    const measure = (focused: boolean): void =>
      setFocusable(focused || (rows > 0 && scrollsByKeyboard(scrollBoxOf(lanes))));
    const remeasure = (): void => measure(document.activeElement === lanes);
    const blurred = (): void => measure(false);
    remeasure();
    const observer = new ResizeObserver(remeasure);
    observer.observe(lanes);
    lanes.addEventListener("blur", blurred);
    return () => {
      observer.disconnect();
      lanes.removeEventListener("blur", blurred);
    };
  }, [rows]);
  return <TimelineView ui={props.ui} view={view} focusable={focusable} lanesRef={lanesRef} />;
}
