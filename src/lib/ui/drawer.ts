import type { DrawerTab, RunStatus } from "@/lib/schema";

export function tabForKey(
  tabs: readonly DrawerTab[],
  current: DrawerTab,
  key: string,
): DrawerTab | null {
  const index = tabs.indexOf(current);
  if (index === -1 || tabs.length === 0) return null;
  switch (key) {
    case "ArrowRight":
      return tabs[(index + 1) % tabs.length] ?? null;
    case "ArrowLeft":
      return tabs[(index - 1 + tabs.length) % tabs.length] ?? null;
    case "Home":
      return tabs[0] ?? null;
    case "End":
      return tabs.at(-1) ?? null;
    default:
      return null;
  }
}

// The open drawer fits its panel, from 260 px up to 64 % of the height it opens over. That cap
// never goes below 320 px. The 2 px are the top border and a little slack.
export const DRAWER_MIN_H = 260;
export const DRAWER_CAP_MIN = 320;
export const DRAWER_CAP_SHARE = 0.64;

export function drawerHeight(head: number, content: number, over: number): number {
  const cap = Math.max(DRAWER_CAP_MIN, Math.round(over * DRAWER_CAP_SHARE));
  return Math.min(cap, Math.max(DRAWER_MIN_H, Math.round(head + content + 2)));
}

// Closes the drawer when a run starts, so the board shows it, and opens it when the run ends, even
// in an error. A run that has already failed when it appears (a trace that could not be loaded)
// moves nothing, since there was no run to watch.
export type RunMoment = {
  readonly runId: string | null;
  readonly status: RunStatus;
  readonly source: "web" | "mcp" | null;
};

// The tab a run ends on.
export function tabOfRun(run: Pick<RunMoment, "source">): DrawerTab {
  return run.source === "mcp" ? "mcp" : "answer";
}

export type DrawerMove = { readonly drawerOpen: boolean; readonly tab?: DrawerTab };

export function drawerOnRun(next: RunMoment, previous: RunMoment): DrawerMove | null {
  if (next.runId !== null && next.runId !== previous.runId) {
    return next.status === "running" ? { drawerOpen: false } : null;
  }
  const ended =
    next.status === "finished" || next.status === "awaiting-approval" || next.status === "error";
  if (ended && previous.status === "running") {
    return { drawerOpen: true, tab: tabOfRun(next) };
  }
  return null;
}
