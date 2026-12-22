import type { StatePresets } from "./fixture-states";
import type { QueryFixtures } from "./query-source";

// The presets of the test state route, and the only place in `src/` that names a fixture. Server
// only: a client import would put the names in the bundle, which `pnpm check:routes` rejects. The
// pause indexes depend on the committed fixtures, and a unit test checks them.
export const STATE_PRESETS: StatePresets = {
  boot: {
    fixture: null,
    pause: null,
    ui: { drawerOpen: false, tab: "answer", traceView: "events" },
    boot: true,
  },
  idle: {
    fixture: null,
    pause: null,
    ui: { drawerOpen: false, tab: "answer", traceView: "events" },
    boot: false,
  },
  welcome: {
    fixture: null,
    pause: null,
    ui: { drawerOpen: true, tab: "answer", traceView: "events" },
    boot: false,
  },
  running: {
    fixture: "fit-run",
    pause: 7,
    ui: { drawerOpen: false, tab: "answer", traceView: "events" },
    boot: false,
  },
  answer: {
    fixture: "fit-run",
    pause: "last",
    ui: { drawerOpen: true, tab: "answer", traceView: "events" },
    boot: false,
  },
  trace: {
    fixture: "fit-run",
    pause: "last",
    ui: { drawerOpen: true, tab: "trace", traceView: "json" },
    boot: false,
  },
  mcp: {
    fixture: "mcp-run",
    pause: "last",
    ui: { drawerOpen: true, tab: "mcp", traceView: "events" },
    boot: false,
  },
  colophon: {
    fixture: null,
    pause: null,
    ui: { drawerOpen: true, tab: "colophon", traceView: "events" },
    boot: false,
  },
};

// The runs `/e2e/states` shows, each as the query string that shows the same state on the page.
export const SHEET_RUNS = {
  running: "?state=running",
  finished: "?state=answer",
  toolError: "?state=answer&fixture=tool-error-run",
  // An unknown state, which ends in the loader's `run-error`.
  error: "?state=unknown",
  // The cards returned before the error stay above its message.
  errorAfterCards: "?state=answer&fixture=error-after-cards-run",
  // The model's provider declined the run (`content-filter`).
  declined: "?state=answer&fixture=declined-run",
  // An MCP client's run: no gate, no context, one call.
  mcp: "?state=mcp",
  // Ends awaiting approval, with the draft card.
  contact: "?state=answer&fixture=contact-run",
} as const;

// The fixtures some queries play instead of their recordings in a test build, so the browser tests
// do not move when a trace is recorded again. Queries not listed here play as in any other build.
export const QUERY_FIXTURES: QueryFixtures = {
  work: "fit-run",
  "mcp-skills": "mcp-run",
};
