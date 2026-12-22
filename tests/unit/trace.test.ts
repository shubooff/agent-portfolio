import { describe, expect, it } from "vitest";
import { bySeq } from "@/lib/run/lanes";
import { reduceAll } from "@/lib/run/reducer";
import { initialState } from "@/lib/run/state";
import {
  droppedLine,
  jsonTokens,
  orderedEvent,
  traceDetail,
  traceRow,
  traceTotals,
} from "@/lib/run/trace";
import type { AgentEvent } from "@/lib/schema";
import {
  contactApproved,
  contactDenied,
  contactSendFailed,
  FIXTURE_NAMES,
  fitRun,
  fixture,
  mcpRun,
  toolErrorRun,
} from "./helpers/runs";

function allRuns(): AgentEvent[][] {
  return [
    ...FIXTURE_NAMES.map((name) => [...fixture(name).events]),
    contactApproved(),
    contactDenied(),
    contactSendFailed(),
  ];
}

describe("the trace's events", () => {
  it("are the run store's events and the answer channel's, in seq order", () => {
    const run = fitRun();
    const state = reduceAll(initialState(), run);
    const answer = run.filter((event) => event.type === "text-delta" || event.type === "block");
    expect(state.events).toHaveLength(run.length - answer.length);
    expect(bySeq(state.events, answer)).toEqual(run);
  });

  it("keep the contact run's events after run-finish, in order, after it", () => {
    const run = contactApproved();
    const state = reduceAll(initialState(), run);
    const types = state.events.map((event) => event.type);
    const finish = types.indexOf("run-finish");
    expect(types.slice(finish + 1)).toEqual(["approval-response", "tool-result"]);
  });
});

describe("a trace row", () => {
  it("is the event's own atMs, its type and its fields", () => {
    const rows = fitRun().map(traceRow);
    expect(rows).toHaveLength(25);
    expect(rows.map((row) => row.t).slice(0, 4)).toEqual(["0ms", "840ms", "1180ms", "1200ms"]);
    const detail = (type: AgentEvent["type"], nth = 0): string =>
      rows.filter((row) => row.type === type)[nth]?.detail ?? "";
    expect(detail("run-start")).toBe("“What kind of work has Robin done?” · work");
    expect(detail("gate-result")).toBe(
      "pass · length ✓ · injection ✓ · on-topic ✓ · personal-data ✓",
    );
    expect(detail("context-ready")).toBe("33 chars · 6 tools");
    expect(detail("step-start")).toBe("step 1");
    expect(detail("tool-call")).toBe('c1 get_roles {"role":"solutions architect"}');
    expect(detail("tool-result")).toBe("c1 get_roles → 1 role · 1 items · 380 ms");
    expect(detail("step-finish")).toBe("step 1 · tool-calls");
    expect(detail("text-delta")).toBe("Needs roles, matching skills and proof from projects.");
    expect(detail("block")).toBe("role · c1-0");
    expect(detail("eval-result")).toBe(
      "verified · schema ✓ · grounding ✓ · tool-use ✓ · completion ✓",
    );
    expect(detail("run-finish")).toBe("3 steps · 6080 ms");
  });

  it("keeps a failing check's detail, a tool error's message and an approval's answer", () => {
    const refused = [...fixture("gate-on-topic-run").events].find(
      (event) => event.type === "gate-result",
    );
    expect(refused === undefined ? "" : traceDetail(refused)).toMatch(
      /^refuse · length ✓ · injection ✓ · on-topic ✗ no topic word from the list · personal-data ✓$/,
    );
    const error = toolErrorRun().find((event) => event.type === "tool-error");
    expect(error === undefined ? "" : traceDetail(error)).toMatch(/^c\d+ get_\w+ ✗ .+ · \d+ ms$/);
    const denied = contactDenied().find((event) => event.type === "approval-response");
    expect(denied === undefined ? "" : traceDetail(denied)).toMatch(/ · denied$/);
    const request = contactDenied().find((event) => event.type === "approval-request");
    expect(request === undefined ? "" : traceDetail(request)).toMatch(
      /^\w+ draft_contact · question$/,
    );
  });

  it("has a detail for every event of every run, and a key unique in its run", () => {
    for (const run of allRuns()) {
      const rows = run.map(traceRow);
      for (const row of rows) expect(row.detail.length, row.key).toBeGreaterThan(0);
      expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
    }
  });
});

describe("the raw JSON", () => {
  it("is each event as JSON.stringify writes it, seq, atMs and type first", () => {
    for (const run of allRuns()) {
      for (const event of run) {
        const tokens = jsonTokens(event);
        const line = tokens.map((token) => token.text).join("");
        expect(line).toBe(JSON.stringify(orderedEvent(event)));
        expect(line.startsWith(`{"seq":${event.seq},"atMs":${event.atMs},"type":"`)).toBe(true);
      }
    }
  });

  it("holds the event and nothing else: parsed back, it is the event", () => {
    for (const run of allRuns()) {
      for (const event of run) {
        const line = jsonTokens(event)
          .map((token) => token.text)
          .join("");
        expect(JSON.parse(line)).toEqual(JSON.parse(JSON.stringify(event)));
      }
    }
  });

  it("marks keys, strings and numbers, and leaves punctuation and literals plain", () => {
    const tokens = jsonTokens(fitRun()[1] ?? fitRun()[0]!);
    expect(tokens.filter((token) => token.kind === "k").map((token) => token.text)).toContain(
      '"verdict"',
    );
    expect(tokens.find((token) => token.text === '"pass"')?.kind).toBe("s");
    expect(tokens.find((token) => token.text === "840")?.kind).toBe("n");
    expect(tokens.some((token) => token.kind === "p" && token.text.includes("true"))).toBe(true);
    // Adjacent punctuation is one token, so a line renders few nodes.
    for (let index = 1; index < tokens.length; index += 1) {
      const pair = [tokens[index - 1]?.kind, tokens[index]?.kind];
      expect(pair).not.toEqual(["p", "p"]);
    }
  });
});

describe("the totals", () => {
  it("are absent until run-finish", () => {
    const run = fitRun();
    const before = reduceAll(initialState(), run.slice(0, -1));
    expect(traceTotals(before.events)).toBeNull();
    expect(traceTotals([])).toBeNull();
  });

  it("are run-finish's fields, a null token count an empty cell and never 0", () => {
    const state = reduceAll(initialState(), fitRun());
    expect(traceTotals(state.events)).toEqual([
      { name: "inputTokens", value: "8700" },
      { name: "outputTokens", value: "" },
      { name: "steps", value: "3" },
      { name: "finishReason", value: "stop" },
      { name: "totalMs", value: "6080" },
    ]);
  });

  it("show an MCP run's null finish reason as an empty cell", () => {
    const state = reduceAll(initialState(), mcpRun());
    const totals = traceTotals(state.events);
    expect(totals?.find((total) => total.name === "finishReason")?.value).toBe("");
    expect(totals?.find((total) => total.name === "steps")?.value).toBe("0");
  });

  it("say the dropped count only above zero", () => {
    expect(droppedLine(0, "events the reducer could not place")).toBeNull();
    expect(droppedLine(2, "events the reducer could not place")).toBe(
      "dropped 2 · events the reducer could not place",
    );
  });
});
