"use client";

import type { ReactNode } from "react";
import { useRunMode } from "@/lib/run/store";
import { badgeText, useTraceMeta } from "./trace-meta";

// Says whether the run is a replay or live. It must stay visible at every width, and no other
// component may read the run's mode.
export function ReplayBadge(props: { word: string; title: string }): ReactNode {
  const mode = useRunMode();
  const meta = useTraceMeta();
  return (
    <span className="badge type-mono-badge" data-part="replay-badge" title={props.title}>
      {badgeText(props.word, mode, meta)}
    </span>
  );
}
