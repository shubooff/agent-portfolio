import type { UiFields } from "@/lib/ui/store";
import type { TraceSource } from "./load";

// The test-only state route: `/?state=<name>&pause=<index|last>&fixture=<name>`. This file is in
// the client bundle, and importing `src/env.ts` would ship every server variable's name. The server
// passes the presets instead, and null presets mean the test flag is off.

export const STATE_NAMES = [
  "boot",
  "idle",
  "welcome",
  "running",
  "answer",
  "trace",
  "mcp",
  "colophon",
] as const;

export type StateName = (typeof STATE_NAMES)[number];

// At phone width the drawer is always expanded, whatever `drawerOpen` says.
export type StateUi = Pick<UiFields, "drawerOpen" | "tab" | "traceView">;

export type StatePreset = {
  // The fixture the state plays, or null for none.
  readonly fixture: string | null;
  // The event index to pause after, or null for a state that plays nothing.
  readonly pause: number | "last" | null;
  readonly ui: StateUi;
  // Only the `boot` state runs the boot overlay.
  readonly boot: boolean;
};

export type StatePresets = Readonly<Record<StateName, StatePreset>>;

// What the URL asked for, before any check.
export type StateRequest = {
  readonly state: string;
  readonly pause: string | null;
  readonly fixture: string | null;
};

// The idle page's drawer, shown when a request fails.
export const IDLE_UI: StateUi = { drawerOpen: false, tab: "answer", traceView: "events" };

export function isStateName(value: string): value is StateName {
  return (STATE_NAMES as readonly string[]).includes(value);
}

// The request in a query string, or null when there is none or the test flag is off. Pure, so a
// component can ask it directly and does not depend on the order effects run in.
export function stateRequest(search: string, enabled: boolean): StateRequest | null {
  if (!enabled) return null;
  const params = new URLSearchParams(search);
  const state = params.get("state");
  if (state === null) return null;
  return { state, pause: params.get("pause"), fixture: params.get("fixture") };
}

// Whether the page was opened through the state route, which then controls pacing, boot and
// scrolling.
export function stateRouteActive(enabled: boolean): boolean {
  return typeof window !== "undefined" && stateRequest(window.location.search, enabled) !== null;
}

// Fetched, never imported, so no fixture ends up in the client bundle.
export const fixtureSource: TraceSource = async (name) => {
  const response = await fetch(`/e2e/fixtures/${encodeURIComponent(name)}`);
  if (!response.ok) throw new Error(`the fixture route answered ${response.status}`);
  return response.json();
};
