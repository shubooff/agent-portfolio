"use client";

import type { ReactNode } from "react";
import { useRunStatus } from "@/lib/run/store";

// Renders the board's <main>, so `data-run` sits on an element React owns. The board's content is
// passed through as server-rendered children.
export function RunAttributes(props: { children: ReactNode }): ReactNode {
  const status = useRunStatus();
  return (
    <main id="main" tabIndex={-1} className="board" data-region="board" data-run={status}>
      {props.children}
    </main>
  );
}
