import { describe, expect, it } from "vitest";
import agentConfig from "../sample-site/agent.config";
import { accumulate, answerLine, type AnswerState, emptyAnswer } from "@/lib/run/answer";
import { reduce, reduceAll } from "@/lib/run/reducer";
import {
  answerPane,
  answerSources,
  callNumber,
  contextCard,
  counters,
  drawerStatus,
  drawerStatusParts,
  formatMs,
  gateCard,
  loopPhase,
  loopSteps,
  meter,
  type RunConfig,
  runStateLabel,
  stepCounter,
  thinkLine,
  toolCard,
  traceCount,
} from "@/lib/run/selectors";
import { initialState, type RunState } from "@/lib/run/state";
import { isCommandText } from "@/lib/ui/ask";
import { AgentEventSchema, type AgentEvent } from "@/lib/schema";
import {
  contactApproved,
  contactDenied,
  contactRun,
  contactSendFailed,
  declinedRun,
  errorAfterCardsRun,
  evalRun,
  fitRun,
  indexOf,
  mcpRun,
  refusedRun,
  sequence,
  toolErrorRun,
} from "./helpers/runs";

const config: RunConfig = agentConfig;

function states(events: readonly AgentEvent[]): RunState[] {
  const out: RunState[] = [];
  let state = initialState();
  for (const event of events) {
    state = reduce(state, event);
    out.push(state);
  }
  return out;
}

function at(events: readonly AgentEvent[], type: AgentEvent["type"], nth = 0): RunState {
  return reduceAll(initialState(), events.slice(0, indexOf(events, type, nth) + 1));
}

const runError = AgentEventSchema.parse({
  type: "run-error",
  seq: 50,
  atMs: 999,
  message: "the stream broke",
});

const ALL_RUNS = {
  fit: fitRun(),
  schema: evalRun("schema"),
  failed: evalRun("grounding"),
  ungrounded: evalRun("tool-use"),
  completion: evalRun("completion"),
  refused: refusedRun(),
  toolError: toolErrorRun(),
  mcp: mcpRun(),
  contact: contactRun(),
  approved: contactApproved(),
  denied: contactDenied(),
  sendFailed: contactSendFailed(),
  declined: declinedRun(),
};

describe("loop phase", () => {
  it("after each event of the main run", () => {
    expect(states(ALL_RUNS.fit).map(loopPhase)).toEqual([
      null, // run-start
      null, // gate-result
      null, // context-ready
      "plan", // step 1 starts, no call yet
      "plan", // text-delta: the answer channel moves nothing
      "call", // three calls open
      "call",
      "call",
      "call", // one result in, two open
      "call",
      "call", // every result in, step 1 still open
      "read", // step 1 finished on tool calls
      "answer", // step 2 starts with no call
      "answer", // text-delta
      "call", // and then calls: the model looked again
      "call", // its result is in, step 2 still open
      "read",
      "answer", // step 3 starts with no call
      "answer", // text-delta
      "answer", // three blocks
      "answer",
      "answer",
      "answer", // step 3 finished on stop
      "answer", // eval-result
      null, // run-finish
    ]);
  });

  it("at the end of a run every reached phase is done and the rest idle", () => {
    const end = reduceAll(initialState(), ALL_RUNS.fit);
    expect(loopSteps(end)).toEqual({ plan: "done", call: "done", read: "done", answer: "done" });
    const contact = reduceAll(initialState(), ALL_RUNS.contact);
    expect(loopSteps(contact)).toEqual({
      plan: "done",
      call: "done",
      read: "idle",
      answer: "done",
    });
  });

  it("an MCP run is only ever Call, and ends with Call alone done", () => {
    expect(states(ALL_RUNS.mcp).map(loopPhase)).toEqual([null, "call", null, null]);
    expect(loopSteps(reduceAll(initialState(), ALL_RUNS.mcp))).toEqual({
      plan: "idle",
      call: "done",
      read: "idle",
      answer: "idle",
    });
  });

  it("a refused gate never starts the loop", () => {
    for (const state of states(ALL_RUNS.refused)) {
      expect(loopPhase(state)).toBeNull();
      expect(loopSteps(state)).toEqual({
        plan: "idle",
        call: "idle",
        read: "idle",
        answer: "idle",
      });
    }
  });

  it("a later step that calls a tool leaves Answer idle: nothing was answered yet", () => {
    const run = ALL_RUNS.fit;
    expect(loopSteps(at(run, "step-start", 1))).toEqual({
      plan: "done",
      call: "done",
      read: "done",
      answer: "active",
    });
    for (const state of [at(run, "tool-call", 3), at(run, "tool-result", 3)]) {
      expect(loopSteps(state)).toEqual({
        plan: "done",
        call: "active",
        read: "done",
        answer: "idle",
      });
    }
    expect(loopSteps(at(run, "step-finish", 1)).answer).toBe("idle");
    expect(loopSteps(at(run, "step-finish", 2))).toEqual({
      plan: "done",
      call: "done",
      read: "done",
      answer: "active",
    });
  });

  it("the current phase is active and an earlier one done", () => {
    expect(loopSteps(at(ALL_RUNS.fit, "step-finish"))).toEqual({
      plan: "done",
      call: "done",
      read: "active",
      answer: "idle",
    });
  });
});

describe("step counter and meter", () => {
  it("idle, step N while running, N steps from run-finish; mcp call for MCP", () => {
    expect(stepCounter(initialState())).toBe("idle");
    expect(stepCounter(at(ALL_RUNS.fit, "context-ready"))).toBe("idle");
    expect(stepCounter(at(ALL_RUNS.fit, "step-start", 1))).toBe("step 2");
    expect(stepCounter(reduceAll(initialState(), ALL_RUNS.fit))).toBe("3 steps");
    expect(stepCounter(reduceAll(initialState(), ALL_RUNS.contact))).toBe("1 step");
    expect(stepCounter(at(ALL_RUNS.mcp, "tool-call"))).toBe("mcp call");
  });

  it("the meter is empty until run-finish, then calls and the recorded totalMs", () => {
    expect(meter(at(ALL_RUNS.fit, "eval-result"))).toBe("");
    expect(meter(reduceAll(initialState(), ALL_RUNS.fit))).toBe("4 calls · 6.1 s");
    expect(meter(reduceAll(initialState(), ALL_RUNS.mcp))).toBe("1 call · 46 ms");
  });

  it("the think line: the idle sentence, empty during and after a run, a run-error's message", () => {
    const idle = agentConfig.ui.agent.idle;
    expect(thinkLine(initialState(), idle)).toBe(idle);
    expect(thinkLine(at(ALL_RUNS.fit, "tool-call"), idle)).toBe("");
    expect(thinkLine(reduceAll(initialState(), ALL_RUNS.fit), idle)).toBe("");
    // The line carries the event's message, for a run that fails midway and for a trace that failed
    // to load.
    const midRun = reduce(at(ALL_RUNS.fit, "tool-call"), runError);
    expect(midRun.status).toBe("error");
    expect(thinkLine(midRun, idle)).toBe("the stream broke");
    expect(thinkLine(reduce(initialState(), runError), idle)).toBe("the stream broke");
  });

  it("formats durations and counts", () => {
    expect(formatMs(0)).toBe("0 ms");
    expect(formatMs(999)).toBe("999 ms");
    expect(formatMs(1000)).toBe("1.0 s");
  });
});

describe("gate card", () => {
  it("idle, screening, pass with the event's check count", () => {
    expect(gateCard(initialState())).toMatchObject({ s: "idle", verdict: "armed", checks: [] });
    expect(gateCard(at(ALL_RUNS.fit, "run-start"))).toMatchObject({
      s: "active",
      verdict: "screening",
    });
    const pass = gateCard(at(ALL_RUNS.fit, "gate-result"));
    expect(pass).toMatchObject({ s: "pass", verdict: "pass · 4 checks" });
    expect(pass.checks.every((check) => check.pass)).toBe(true);
  });

  it("a refusal names the first failing check, each check keeps its own pass", () => {
    const refused = gateCard(reduceAll(initialState(), ALL_RUNS.refused));
    expect(refused).toMatchObject({ s: "refuse", verdict: "refused · on-topic" });
    expect(refused.checks.map((check) => [check.name, check.pass])).toEqual([
      ["length", true],
      ["injection", true],
      ["on-topic", false],
      ["personal-data", true],
    ]);
  });

  // The short form is the verdict before its ` · `. A verdict of one part is its own short form.
  it("gives every verdict a short form that is its prefix", () => {
    const pass = gateCard(at(ALL_RUNS.fit, "gate-result"));
    expect(pass).toMatchObject({ verdict: "pass · 4 checks", short: "pass" });
    const refused = gateCard(reduceAll(initialState(), ALL_RUNS.refused));
    expect(refused).toMatchObject({ verdict: "refused · on-topic", short: "refused" });
    expect(gateCard(at(ALL_RUNS.mcp, "run-start"))).toMatchObject({
      verdict: "not used · mcp",
      short: "not used",
    });
    expect(gateCard(initialState(), "", true)).toMatchObject({
      verdict: "unknown · try /help",
      short: "unknown",
    });
    for (const card of [
      gateCard(initialState()),
      gateCard(at(ALL_RUNS.fit, "run-start")),
      gateCard(initialState(), "Is he a fit"),
      gateCard(initialState(), "/whoami"),
    ]) {
      expect(card.short).toBe(card.verdict);
    }
    for (const card of [pass, refused]) {
      expect(card.verdict.startsWith(`${card.short} · `)).toBe(true);
    }
  });

  it("listens to the ask text only while no run is in progress", () => {
    expect(gateCard(initialState(), "Is he a fit")).toMatchObject({
      s: "listen",
      verdict: "11 chars",
    });
    expect(gateCard(initialState(), "/whoami")).toMatchObject({ s: "listen", verdict: "command" });
    expect(gateCard(initialState(), "")).toMatchObject({ s: "idle", verdict: "armed" });
    // The gate and the ask box use the same predicate, which allows leading spaces.
    for (const text of ["  /who", "\t/rules", " / "]) {
      expect(isCommandText(text)).toBe(true);
      expect(gateCard(initialState(), text)).toMatchObject({ s: "listen", verdict: "command" });
    }
    expect(gateCard(initialState(), "  who")).toMatchObject({ s: "listen", verdict: "5 chars" });
    // A run in progress keeps its own gate, whatever the visitor types.
    expect(gateCard(at(ALL_RUNS.fit, "run-start"), "Is he a fit").s).toBe("active");
    expect(gateCard(at(ALL_RUNS.mcp, "run-start"), "Is he a fit").s).toBe("quiet");
    expect(gateCard(reduceAll(initialState(), contactRun()), "/x").s).toBe("pass");
    // Once the run has ended, the box's state shows again, and the run's gate when the box empties.
    const finished = reduceAll(initialState(), ALL_RUNS.fit);
    expect(gateCard(finished, "Is he a fit")).toMatchObject({ s: "listen", verdict: "11 chars" });
    expect(gateCard(finished, "").s).toBe("pass");
  });

  it("reads `unknown · try /help` for a command that matched none, outside a run", () => {
    expect(gateCard(initialState(), "/x", true)).toMatchObject({
      s: "listen",
      verdict: "unknown · try /help",
      checks: [],
    });
    const finished = reduceAll(initialState(), ALL_RUNS.fit);
    expect(gateCard(finished, "/r", true).verdict).toBe("unknown · try /help");
    expect(gateCard(at(ALL_RUNS.fit, "run-start"), "/x", true).s).toBe("active");
  });

  it("an MCP run does not use the gate", () => {
    expect(gateCard(at(ALL_RUNS.mcp, "run-start"))).toMatchObject({
      s: "quiet",
      verdict: "not used · mcp",
    });
  });
});

describe("tool cards", () => {
  it("idle before a run, quiet until the first call, active, then done", () => {
    expect(toolCard(initialState(), "get_roles", config).s).toBe("idle");
    const run = ALL_RUNS.fit;
    expect(toolCard(at(run, "step-start"), "get_roles", config).s).toBe("quiet");
    expect(toolCard(at(run, "tool-call"), "get_roles", config).s).toBe("active");
    expect(toolCard(at(run, "tool-result"), "get_roles", config).s).toBe("done");
    expect(toolCard(reduceAll(initialState(), run), "get_roles", config)).toEqual({
      s: "done",
      line: null,
    });
    expect(toolCard(reduceAll(initialState(), run), "get_about", config).s).toBe("quiet");
    expect(toolCard(reduceAll(initialState(), run), "draft_contact", config).s).toBe("quiet");
  });

  it("a card is never quiet because of what the recorded run will do later", () => {
    const run = ALL_RUNS.fit;
    for (const state of states(run).slice(1, indexOf(run, "tool-call", 2))) {
      expect(toolCard(state, "get_projects", config).s).toBe("quiet");
    }
  });

  it("a second call to a done tool is active again while it runs", () => {
    const run = ALL_RUNS.fit;
    expect(toolCard(at(run, "step-finish"), "get_projects", config).s).toBe("done");
    expect(toolCard(at(run, "tool-call", 3), "get_projects", config).s).toBe("active");
    expect(toolCard(at(run, "tool-result", 3), "get_projects", config).s).toBe("done");
  });

  it("get_lab is built: idle at rest, quiet while a run does not call it", () => {
    expect(toolCard(initialState(), "get_lab", config).s).toBe("idle");
    expect(toolCard(at(ALL_RUNS.fit, "step-finish"), "get_lab", config).s).toBe("quiet");
  });

  it("a tool the config declares `later` is later, always", () => {
    const later: RunConfig = {
      ...config,
      tools: config.tools.map((tool) =>
        tool.name === "get_lab" ? { ...tool, status: "later", mcp: "later", query: null } : tool,
      ),
    };
    for (const state of [initialState(), ...states(ALL_RUNS.fit)]) {
      expect(toolCard(state, "get_lab", later).s).toBe("later");
    }
  });

  it("an error shows its message; an open call after the run shows no result", () => {
    const errored = reduceAll(initialState(), ALL_RUNS.toolError);
    expect(toolCard(errored, "get_projects", config)).toEqual({
      s: "error",
      line: "get_projects did not answer: the projects index could not be read",
    });
    expect(toolCard(errored, "get_roles", config).s).toBe("done");
    const finish = AgentEventSchema.parse({
      type: "run-finish",
      seq: 40,
      atMs: 500,
      usage: { inputTokens: null, outputTokens: null, steps: 0, finishReason: null },
      totalMs: 500,
    });
    const unanswered = reduce(at(ALL_RUNS.fit, "tool-call"), finish);
    expect(toolCard(unanswered, "get_roles", config)).toEqual({ s: "error", line: "no result" });
  });

  it("a retry after an error is active while it runs; the error shows again once it settles", () => {
    const errored = toolErrorRun();
    const prefix = errored.slice(0, indexOf(errored, "tool-result") + 2); // to step-finish 1
    const retry = sequence(
      [
        { type: "step-start", atMs: 420, step: 2 },
        { type: "tool-call", atMs: 440, callId: "e3", step: 2, tool: "get_projects", input: {} },
        {
          type: "tool-result",
          atMs: 500,
          callId: "e3",
          tool: "get_projects",
          summary: "2 projects",
          durationMs: 60,
          itemCount: 2,
          sourceIds: ["project-agent", "project-knowledge-base"],
        },
      ],
      prefix.length,
    );
    const run = [...prefix, ...retry];
    expect(toolCard(at(run, "tool-call", 2), "get_projects", config)).toEqual({
      s: "active",
      line: null,
    });
    expect(toolCard(at(run, "tool-result", 1), "get_projects", config)).toEqual({
      s: "error",
      line: "get_projects did not answer: the projects index could not be read",
    });
  });

  it("draft_contact: awaiting, sending, done, error after a failed send, denied", () => {
    const contact = ALL_RUNS.approved;
    expect(toolCard(at(contact, "approval-request"), "draft_contact", config).s).toBe("awaiting");
    expect(toolCard(at(contact, "approval-response"), "draft_contact", config)).toEqual({
      s: "sending",
      line: "sending",
    });
    expect(toolCard(reduceAll(initialState(), contact), "draft_contact", config).s).toBe("done");
    expect(
      toolCard(reduceAll(initialState(), ALL_RUNS.sendFailed), "draft_contact", config).s,
    ).toBe("error");
    expect(toolCard(reduceAll(initialState(), ALL_RUNS.denied), "draft_contact", config)).toEqual({
      s: "denied",
      line: "denied",
    });
  });
});

describe("context cards", () => {
  const caption = (key: string): string | undefined =>
    config.contextCards.find((card) => card.id === key)?.caption;

  it("idle before the gate, active from a pass to context-ready, done after", () => {
    const run = ALL_RUNS.fit;
    expect(contextCard(at(run, "run-start"), "who", config)).toEqual({
      s: "idle",
      line: caption("who"),
    });
    expect(contextCard(at(run, "gate-result"), "who", config).s).toBe("active");
    expect(contextCard(at(run, "context-ready"), "who", config).s).toBe("done");
  });

  it("a run that ended between the gate and context-ready leaves every card idle", () => {
    const ended = reduce(at(ALL_RUNS.fit, "gate-result"), runError);
    expect(ended.status).toBe("error");
    for (const card of config.contextCards) {
      expect(contextCard(ended, card.id, config)).toEqual({ s: "idle", line: card.caption });
    }
  });

  it("the question and tools lines come from context-ready", () => {
    const ready = at(ALL_RUNS.fit, "context-ready");
    expect(contextCard(ready, "question", config).line).toBe("33 / 300 chars · no history");
    expect(contextCard(ready, "tools", config).line).toBe("6 tools · JSON schemas");
    expect(contextCard(at(ALL_RUNS.fit, "gate-result"), "question", config).line).toBe(
      caption("question"),
    );
  });

  it("tools is active while the loop is planning", () => {
    expect(contextCard(at(ALL_RUNS.fit, "step-start"), "tools", config).s).toBe("active");
    expect(contextCard(at(ALL_RUNS.fit, "tool-call"), "tools", config).s).toBe("done");
  });

  it("profile says cache hit only once a step reported cached tokens above zero", () => {
    const run = ALL_RUNS.fit;
    expect(contextCard(at(run, "tool-result", 2), "profile", config).line).toBe(caption("profile"));
    expect(contextCard(at(run, "step-finish"), "profile", config).line).toBe(
      "cache hit · 1,840 tokens",
    );
    expect(contextCard(at(run, "step-finish", 1), "profile", config).line).toBe(
      "cache hit · 4,150 tokens",
    );
    expect(contextCard(at(run, "step-finish", 2), "profile", config).line).toBe(
      "cache hit · 7,130 tokens",
    );
    for (const state of states(ALL_RUNS.contact)) {
      expect(contextCard(state, "profile", config).line).toBe(caption("profile"));
    }
  });

  it("limits is active while a step is open and done after run-finish, with the step and limits", () => {
    const run = ALL_RUNS.fit;
    expect(contextCard(at(run, "step-start", 1), "limits", config)).toEqual({
      s: "active",
      line: "step 2 / 4 · 1,200 tokens out",
    });
    expect(contextCard(at(run, "step-finish", 1), "limits", config).s).toBe("done");
    expect(contextCard(reduceAll(initialState(), run), "limits", config)).toEqual({
      s: "done",
      line: "step 3 / 4 · 1,200 tokens out",
    });
  });

  it("format is active while the loop answers and done after run-finish", () => {
    const run = ALL_RUNS.fit;
    expect(contextCard(at(run, "step-start", 2), "format", config).s).toBe("active");
    expect(contextCard(reduceAll(initialState(), run), "format", config)).toEqual({
      s: "done",
      line: caption("format"),
    });
  });

  it("a refusal leaves every card idle; an MCP run leaves them quiet", () => {
    const refused = reduceAll(initialState(), ALL_RUNS.refused);
    const mcp = reduceAll(initialState(), ALL_RUNS.mcp);
    for (const card of config.contextCards) {
      expect(contextCard(refused, card.id, config)).toEqual({ s: "idle", line: card.caption });
      expect(contextCard(mcp, card.id, config).s).toBe("quiet");
    }
  });
});

describe("run state label", () => {
  const end = (events: readonly AgentEvent[]): RunState => reduceAll(initialState(), events);

  it("follows the table", () => {
    expect(runStateLabel(initialState())).toEqual({ s: "idle", text: "ready" });
    expect(runStateLabel(at(ALL_RUNS.fit, "step-start"))).toEqual({ s: "busy", text: "working" });
    expect(runStateLabel(at(ALL_RUNS.mcp, "tool-call"))).toEqual({ s: "busy", text: "mcp call" });
    expect(runStateLabel(end(ALL_RUNS.contact))).toEqual({ s: "busy", text: "awaiting approval" });
    expect(runStateLabel(end(ALL_RUNS.fit))).toEqual({ s: "done", text: "answered" });
    expect(runStateLabel(end(ALL_RUNS.failed))).toEqual({
      s: "error",
      text: "answered · failed checks",
    });
    for (const run of [ALL_RUNS.schema, ALL_RUNS.completion]) {
      expect(runStateLabel(end(run))).toEqual({ s: "error", text: "answered · failed checks" });
    }
    expect(runStateLabel(end(ALL_RUNS.ungrounded))).toEqual({
      s: "error",
      text: "answered · ungrounded",
    });
    expect(runStateLabel(end(ALL_RUNS.refused))).toEqual({ s: "done", text: "refused" });
    // The model's provider declined: finished, but nothing was answered.
    expect(runStateLabel(end(ALL_RUNS.declined))).toEqual({ s: "done", text: "declined" });
    expect(runStateLabel(at(ALL_RUNS.declined, "step-finish"))).toEqual({
      s: "busy",
      text: "working",
    });
    expect(runStateLabel(end(ALL_RUNS.denied))).toEqual({ s: "done", text: "not sent" });
    expect(runStateLabel(end(ALL_RUNS.sendFailed))).toEqual({ s: "error", text: "not sent" });
    expect(runStateLabel(end(ALL_RUNS.approved))).toEqual({ s: "done", text: "answered" });
    expect(runStateLabel(end(ALL_RUNS.mcp))).toEqual({ s: "done", text: "returned" });
    expect(runStateLabel(reduce(at(ALL_RUNS.fit, "step-start"), runError))).toEqual({
      s: "error",
      text: "error",
    });
  });
});

describe("drawer status", () => {
  const end = (events: readonly AgentEvent[]): RunState => reduceAll(initialState(), events);

  it("is the evaluator's verdict and never more", () => {
    expect(drawerStatus(initialState())).toBeNull();
    expect(drawerStatus(at(ALL_RUNS.fit, "gate-result"))).toBe("working");
    expect(drawerStatus(at(ALL_RUNS.fit, "step-start", 1))).toBe("working · step 2");
    expect(drawerStatus(end(ALL_RUNS.fit))).toBe("verified · 5 sources · 4 calls");
    expect(drawerStatus(end(ALL_RUNS.failed))).toBe(
      "failed · grounding: cited role-solutions-architect, project-storefronts; not returned: project-storefronts",
    );
    expect(drawerStatus(end(ALL_RUNS.schema))).toBe(
      "failed · schema: 2 outputs and 1 card checked; get_skills output c2 failed at itemCount",
    );
    expect(drawerStatus(end(ALL_RUNS.completion))).toBe(
      "failed · completion: final reason length · 2 / 4 steps · largest step 1200 / 1200 tokens",
    );
    expect(drawerStatus(end(ALL_RUNS.ungrounded))).toBe("ungrounded · 0 tool results and no draft");
    expect(drawerStatus(end(ALL_RUNS.refused))).toBe(
      "refused · on-topic: no topic word from the list",
    );
    expect(drawerStatus(end(ALL_RUNS.mcp))).toBe("mcp · 1 call");
    // A declined run names the evaluator's completion check, not its `ungrounded` verdict.
    expect(drawerStatus(end(ALL_RUNS.declined))).toBe(
      "declined · completion: final reason content-filter · 1 / 4 steps · largest step 0 / 1200 tokens",
    );
    // Already before run-finish, from the refusing step-finish on.
    expect(drawerStatus(at(ALL_RUNS.declined, "step-finish"))).toBe("declined");
    expect(drawerStatus(at(ALL_RUNS.declined, "eval-result"))).toBe(
      "declined · completion: final reason content-filter · 1 / 4 steps · largest step 0 / 1200 tokens",
    );
    expect(drawerStatus(reduce(at(ALL_RUNS.fit, "step-start"), runError))).toBe(
      "error · the stream broke",
    );
  });

  it("says grounded only when the grounding check passed, at every point of every run", () => {
    for (const events of Object.values(ALL_RUNS)) {
      for (const state of states(events)) {
        const text = drawerStatus(state) ?? "";
        if (!/\bgrounded\b/.test(text)) continue;
        const grounding = state.eval?.checks.find((check) => check.name === "grounding");
        expect(grounding?.pass).toBe(true);
      }
    }
  });
});

describe("counters", () => {
  it("calls, distinct sources of done calls, step over the config's max", () => {
    expect(counters(initialState(), config)).toEqual({
      calls: 0,
      sources: 0,
      step: 0,
      maxSteps: 4,
    });
    expect(counters(reduceAll(initialState(), ALL_RUNS.fit), config)).toEqual({
      calls: 4,
      sources: 5,
      step: 3,
      maxSteps: 4,
    });
    expect(counters(reduceAll(initialState(), ALL_RUNS.toolError), config).sources).toBe(4);
  });

  it("a call's number is its place in call order, from 1", () => {
    const state = reduceAll(initialState(), ALL_RUNS.fit);
    expect(["c1", "c2", "c3", "c4", "nope"].map((id) => callNumber(state, id))).toEqual([
      1,
      2,
      3,
      4,
      null,
    ]);
  });
});

// The run state and the accumulator after the first `count` events, fed as the provider feeds them:
// text and cards to the accumulator, everything else to the reducer.
function playBoth(
  events: readonly AgentEvent[],
  count = events.length,
): { run: RunState; answer: AnswerState } {
  let run = initialState();
  let answer = emptyAnswer();
  for (const event of events.slice(0, count)) {
    if (event.type === "text-delta" || event.type === "block")
      answer = accumulate(answer, event, run);
    else run = reduce(run, event);
  }
  return { run, answer };
}

// fit-run's last text as the answer line shows it, without its citation markers.
const FIT_LINE =
  "Robin works as a solutions architect on web platforms, data access and AI systems, with the architecture skills the role names, and built the harbour handbook assistant end to end.";

describe("the answer channel's selectors", () => {
  const idle = agentConfig.ui.agent.idle;

  it("puts the current step's text on the think line while the run plays, and nothing after", () => {
    const fit = ALL_RUNS.fit;
    const firstText = fit[indexOf(fit, "text-delta")];
    if (firstText?.type !== "text-delta") throw new Error("fit-run writes text");
    const afterText = playBoth(fit, indexOf(fit, "text-delta") + 1);
    expect(thinkLine(afterText.run, idle, afterText.answer)).toBe(firstText.text);
    const step2 = playBoth(fit, indexOf(fit, "step-start", 1) + 1);
    expect(thinkLine(step2.run, idle, step2.answer)).toBe("");
    const done = playBoth(fit);
    expect(thinkLine(done.run, idle, done.answer)).toBe("");
  });

  it("composes until the first card, then answers with the last step's text and the cards", () => {
    const fit = ALL_RUNS.fit;
    expect(answerPane(initialState(), emptyAnswer())).toEqual({ kind: "welcome" });
    const running = playBoth(fit, indexOf(fit, "block"));
    expect(answerPane(running.run, running.answer)).toEqual({ kind: "composing" });
    const firstCard = playBoth(fit, indexOf(fit, "block") + 1);
    const landing = answerPane(firstCard.run, firstCard.answer);
    expect(landing.kind).toBe("answer");
    if (landing.kind !== "answer") return;
    expect(landing.cards).toHaveLength(1);
    expect(landing.followUpsOf).toBeNull();

    const done = playBoth(fit);
    const view = answerPane(done.run, done.answer);
    if (view.kind !== "answer") throw new Error("a finished run answers");
    expect(view.prompt).toBe(done.run.prompt);
    expect(view.line).toBe(FIT_LINE);
    const blocks = fit.filter((event) => event.type === "block");
    expect(view.cards.map((item) => item.card.id)).toEqual(
      blocks.map((event) => (event.type === "block" ? event.block.id : "")),
    );
    expect(view.cards.map((item) => item.tool)).toEqual([
      "get_roles",
      "get_skills",
      "get_projects",
    ]);
    expect(view.followUpsOf).toBe(done.run.queryId);
  });

  // The model cites in brackets. The answer line and the think line drop a marker whose ids are the
  // run's sources, and keep any other.
  it("drops the run's citation markers from the answer line and the think line", () => {
    const fit = ALL_RUNS.fit;
    const last = indexOf(fit, "text-delta", 2);
    const raw = fit[last];
    if (raw?.type !== "text-delta") throw new Error("fit-run writes three texts");
    expect(raw.text).toMatch(/\[role-solutions-architect\]/);

    const done = playBoth(fit);
    const view = answerPane(done.run, done.answer);
    if (view.kind !== "answer") throw new Error("a finished run answers");
    expect(view.line).toBe(FIT_LINE);
    expect(view.line).not.toMatch(/\[/);

    const writing = playBoth(fit, last + 1);
    expect(thinkLine(writing.run, idle, writing.answer)).toBe(FIT_LINE);

    // A bracket that names no source of the run is the model's own text and stays, as does a marker
    // that mixes a source with an unknown id.
    const edited = fit.map((event, index) =>
      index === last && event.type === "text-delta"
        ? {
            ...event,
            text: "Designs platforms [role-solutions-architect] [project-unknown] [note 1] [role-solutions-architect, x] [project-knowledge-base; skill-architecture].",
          }
        : event,
    );
    const mixed = answerPane(playBoth(edited).run, playBoth(edited).answer);
    if (mixed.kind !== "answer") throw new Error("a finished run answers");
    expect(mixed.line).toBe(
      "Designs platforms [project-unknown] [note 1] [role-solutions-architect, x].",
    );
    // A marker that opens a paragraph keeps the blank line before it.
    const paragraphs = fit.map((event, index) =>
      index === last && event.type === "text-delta"
        ? {
            ...event,
            text: "Designs platforms [role-solutions-architect].\n\n[project-knowledge-base] Builds agents.",
          }
        : event,
    );
    const split = answerPane(playBoth(paragraphs).run, playBoth(paragraphs).answer);
    if (split.kind !== "answer") throw new Error("a finished run answers");
    expect(split.line).toBe("Designs platforms.\n\n Builds agents.");
  });

  it("lists the done calls' sources once each, in the order they returned", () => {
    const fit = ALL_RUNS.fit;
    const state = reduceAll(initialState(), fit);
    const expected: string[] = [];
    for (const event of fit) {
      if (event.type !== "tool-result") continue;
      for (const id of event.sourceIds) if (!expected.includes(id)) expected.push(id);
    }
    expect(answerSources(state)).toEqual(expected);
    const toolError = reduceAll(initialState(), ALL_RUNS.toolError);
    for (const call of Object.values(toolError.calls)) {
      if (call.status === "error") {
        for (const id of call.sourceIds) expect(answerSources(toolError)).not.toContain(id);
      }
    }
  });

  it("says why a refused or errored run has no answer", () => {
    const refused = playBoth(ALL_RUNS.refused);
    const view = answerPane(refused.run, refused.answer);
    expect(view.kind).toBe("refused");
    if (view.kind !== "refused") return;
    expect(view.checks.map((check) => check.name)).toEqual(["on-topic"]);
    expect(view.checks.every((check) => !check.pass && check.detail.length > 0)).toBe(true);

    // A run that errors before any card arrived shows the message alone.
    const fit = ALL_RUNS.fit;
    const before = playBoth([...fit.slice(0, indexOf(fit, "block")), runError]);
    expect(before.answer.texts.length).toBeGreaterThan(0);
    expect(answerPane(before.run, before.answer)).toEqual({
      kind: "error",
      prompt: before.run.prompt,
      cards: [],
      message: "the stream broke",
    });
    // A run-error with no run behind it (a trace that failed to load) has no cards either.
    expect(answerPane(reduce(initialState(), runError), emptyAnswer())).toEqual({
      kind: "error",
      prompt: null,
      cards: [],
      message: "the stream broke",
    });
  });

  // The cards keep their arrival order and their tools. The unfinished text, the sources and the
  // follow-ups are not shown.
  it("keeps the cards that arrived before a run-error, and drops the unfinished text", () => {
    const run = errorAfterCardsRun();
    const played = playBoth(run);
    expect(played.run.status).toBe("error");
    expect(answerLine(played.answer, played.run.runId)).not.toBe("");
    const view = answerPane(played.run, played.answer);
    const blocks = run.flatMap((event) => (event.type === "block" ? [event] : []));
    const error = run.at(-1);
    if (error?.type !== "run-error") throw new Error("the fixture ends on its run-error");
    expect(view).toEqual({
      kind: "error",
      prompt: played.run.prompt,
      cards: blocks.map((event) => ({
        seq: event.seq,
        card: event.block,
        tool: event.block.id.startsWith("c1-") ? "get_roles" : "get_skills",
      })),
      message: error.message,
    });

    // The same cards the run showed the moment before its error.
    const lastBefore = playBoth(run, run.length - 1);
    const answering = answerPane(lastBefore.run, lastBefore.answer);
    if (answering.kind !== "answer") throw new Error("the run answers before its error");
    if (view.kind !== "error") throw new Error("the run ends in its error");
    expect(view.cards).toEqual(answering.cards);

    // A later run-error with a runId of its own shows none of the previous run's cards.
    const loader = AgentEventSchema.parse({ ...runError, runId: "query:nope#2" });
    expect(answerPane(reduce(played.run, loader), played.answer)).toMatchObject({
      kind: "error",
      prompt: null,
      cards: [],
    });
  });

  // With no text and no card, the pane shows neither, only the config's sentence and the check.
  it("says that the model declined a run, and names the check that read it", () => {
    const declined = playBoth(ALL_RUNS.declined);
    const completion = declined.run.eval?.checks.find((check) => check.name === "completion");
    expect(completion?.pass).toBe(false);
    expect(answerPane(declined.run, declined.answer)).toEqual({
      kind: "declined",
      prompt: declined.run.prompt,
      cards: [],
      checks: [completion],
    });
    // The pane is the same before run-finish, once the evaluator has read the refusing step.
    const before = playBoth(ALL_RUNS.declined, ALL_RUNS.declined.length - 1);
    expect(answerPane(before.run, before.answer)).toEqual(
      answerPane(declined.run, declined.answer),
    );
    // Without an eval-result there is no check to name, and the status line says the word alone.
    const unevaluated = ALL_RUNS.declined.filter((event) => event.type !== "eval-result");
    const bare = playBoth(unevaluated);
    expect(answerPane(bare.run, bare.answer)).toMatchObject({ kind: "declined", checks: [] });
    expect(drawerStatus(bare.run)).toBe("declined");
    expect(drawerStatusParts(bare.run)).toEqual([{ text: "declined", tone: null }]);
  });

  // `eval-result` comes before `run-finish` and is held on screen for 400 ms, so waiting for
  // `run-finish` would show `ungrounded` for that long. The refusal is known from its `step-finish`
  // on.
  it("says declined from the refusing step-finish on, at every event of the declined run", () => {
    const events = ALL_RUNS.declined;
    const refusal = events.findIndex(
      (event) => event.type === "step-finish" && event.finishReason === "content-filter",
    );
    expect(refusal).toBeGreaterThan(0);
    expect(indexOf(events, "eval-result")).toBeLessThan(indexOf(events, "run-finish"));
    for (let count = refusal + 1; count <= events.length; count += 1) {
      const { run, answer } = playBoth(events, count);
      const at = events[count - 1]?.type;
      const status = drawerStatus(run) ?? "";
      expect(status, `after ${at}`).toMatch(/^declined\b/);
      expect(status, `after ${at}`).not.toMatch(/ungrounded/);
      expect(
        drawerStatusParts(run)
          ?.map((part) => part.text)
          .join(""),
        `after ${at}`,
      ).toBe(status);
      expect(answerPane(run, answer).kind, `after ${at}`).toBe("declined");
    }
    const before = playBoth(events, refusal);
    expect(drawerStatus(before.run)).toBe("working · step 1");
    expect(answerPane(before.run, before.answer)).toEqual({ kind: "composing" });
  });

  it("keeps the cards a declined run's tools returned, and drops its unfinished text", () => {
    const fit = ALL_RUNS.fit;
    const upTo = fit.slice(0, indexOf(fit, "step-finish", 2));
    const evalEvent = fit[indexOf(fit, "eval-result")];
    if (evalEvent?.type !== "eval-result") throw new Error("fit-run is evaluated");
    const run = [
      ...upTo,
      ...sequence(
        [
          {
            type: "step-finish",
            atMs: 9000,
            step: 3,
            finishReason: "content-filter",
            usage: { inputTokens: 900, outputTokens: 12, cachedInputTokens: null },
          },
          {
            type: "eval-result",
            atMs: 9010,
            checks: evalEvent.checks.map((check) =>
              check.name === "completion"
                ? { ...check, pass: false, detail: "final reason content-filter" }
                : check,
            ),
            verdict: "failed",
          },
          {
            type: "run-finish",
            atMs: 9020,
            usage: { inputTokens: 900, outputTokens: 12, steps: 3, finishReason: "content-filter" },
            totalMs: 9020,
          },
        ],
        upTo.length,
      ),
    ];
    const played = playBoth(run);
    expect(answerLine(played.answer, played.run.runId)).not.toBe("");
    const view = answerPane(played.run, played.answer);
    const answering = answerPane(playBoth(upTo).run, playBoth(upTo).answer);
    if (view.kind !== "declined" || answering.kind !== "answer") {
      throw new Error("the run answers, then is declined");
    }
    expect(view.cards).toEqual(answering.cards);
    expect(view.cards.length).toBeGreaterThan(0);
    expect(view.checks.map((check) => check.detail)).toEqual(["final reason content-filter"]);
    expect(runStateLabel(played.run)).toEqual({ s: "done", text: "declined" });
  });

  it("leaves a declined run that drafted a message to the draft", () => {
    const contact = ALL_RUNS.contact;
    const run = contact.map((event) =>
      event.type === "run-finish"
        ? { ...event, usage: { ...event.usage, finishReason: "content-filter" as const } }
        : event,
    );
    const state = reduceAll(initialState(), run);
    expect(runStateLabel(state)).toEqual({ s: "busy", text: "awaiting approval" });
    expect(answerPane(state, playBoth(run).answer).kind).toBe("answer");
  });

  it("splits the status line so only the verdict word or the failing check is coloured", () => {
    for (const events of Object.values(ALL_RUNS)) {
      const state = reduceAll(initialState(), events);
      const parts = drawerStatusParts(state);
      expect(parts?.map((part) => part.text).join("") ?? null).toBe(drawerStatus(state));
    }
    const verified = drawerStatusParts(reduceAll(initialState(), ALL_RUNS.fit));
    expect(verified?.[0]).toEqual({ text: "verified", tone: "ok" });
    const failed = drawerStatusParts(reduceAll(initialState(), ALL_RUNS.failed));
    expect(failed?.find((part) => part.tone === "bad")?.text).toBe("grounding");
    expect(drawerStatusParts(initialState())).toBeNull();
  });

  it("counts every event of the trace, the accumulator's included", () => {
    const fit = ALL_RUNS.fit;
    const done = playBoth(fit);
    expect(traceCount(done.run, done.answer)).toBe(fit.length);
    expect(traceCount(initialState(), emptyAnswer())).toBe(0);
  });
});
