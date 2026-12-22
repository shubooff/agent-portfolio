import { describe, expect, it } from "vitest";
import { reduce, reduceAll } from "@/lib/run/reducer";
import { initialState, type RunState } from "@/lib/run/state";
import { AgentEventSchema, TraceSchema, type AgentEvent, type ToolName } from "@/lib/schema";
import {
  asTrace,
  contactApproved,
  contactDenied,
  contactRun,
  contactSendFailed,
  type Draft,
  FIXTURE_NAMES,
  fitRun,
  fixture,
  indexOf,
  mcpRun,
  PASSED_EVAL,
  PASSED_GATE,
  refusedRun,
  sequence,
  toolErrorRun,
} from "./helpers/runs";

function event(draft: Draft, seq = 99): AgentEvent {
  return AgentEventSchema.parse({ ...draft, seq });
}

function upTo(events: readonly AgentEvent[], type: AgentEvent["type"], nth = 0): RunState {
  return reduceAll(initialState(), events.slice(0, indexOf(events, type, nth) + 1));
}

// The only change a dropped event may make.
function expectDropped(state: RunState, next: RunState): void {
  expect(next).not.toBe(state);
  expect(next).toEqual({ ...state, dropped: state.dropped + 1 });
}

function expectIgnored(state: RunState, next: RunState): void {
  expect(next).toBe(state);
}

const sample = {
  runStart: (runId = "run-other"): Draft => ({
    type: "run-start",
    atMs: 0,
    runId,
    mode: "live",
    source: "web",
    prompt: "What has he built?",
    queryId: null,
  }),
  gate: (): Draft => ({ type: "gate-result", atMs: 5, verdict: "pass", checks: [...PASSED_GATE] }),
  context: (): Draft => ({ type: "context-ready", atMs: 6, promptChars: 18, toolCount: 5 }),
  stepStart: (step: number): Draft => ({ type: "step-start", atMs: 7, step }),
  stepFinish: (step: number): Draft => ({
    type: "step-finish",
    atMs: 8,
    step,
    finishReason: "stop",
    usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: null },
  }),
  call: (callId: string, step: number | null = 1, tool: ToolName = "get_skills"): Draft => ({
    type: "tool-call",
    atMs: 9,
    callId,
    step,
    tool,
    input: {},
  }),
  result: (callId: string, tool: ToolName = "get_skills"): Draft => ({
    type: "tool-result",
    atMs: 10,
    callId,
    tool,
    summary: "done",
    durationMs: 1,
    itemCount: 1,
    sourceIds: ["skill-x"],
  }),
  error: (callId: string, tool: ToolName = "get_skills"): Draft => ({
    type: "tool-error",
    atMs: 11,
    callId,
    tool,
    message: "failed",
    durationMs: 1,
  }),
  approvalRequest: (callId: string): Draft => ({
    type: "approval-request",
    atMs: 12,
    callId,
    tool: "draft_contact",
    draft: { intent: "other", name: "", email: "", message: "" },
  }),
  approvalResponse: (callId: string, approved: boolean): Draft => ({
    type: "approval-response",
    atMs: 13,
    callId,
    approved,
  }),
  textDelta: (): Draft => ({ type: "text-delta", atMs: 14, text: "streamed text" }),
  block: (): Draft => ({
    type: "block",
    atMs: 15,
    block: {
      card: "role",
      id: "c1-0",
      sourceIds: ["role-solutions-architect"],
      sample: false,
      title: "Solutions architect",
      company: null,
      period: { from: "2022", to: null },
      scope: "teams",
      proof: [],
    },
  }),
  evalResult: (): Draft => ({
    type: "eval-result",
    atMs: 16,
    checks: [...PASSED_EVAL],
    verdict: "verified",
  }),
  runFinish: (): Draft => ({
    type: "run-finish",
    atMs: 17,
    usage: { inputTokens: null, outputTokens: null, steps: 1, finishReason: "stop" },
    totalMs: 17,
  }),
  runError: (): Draft => ({ type: "run-error", atMs: 18, message: "the stream broke" }),
  // A trace that fails to load ends in a run of its own, with its own runId.
  loaderError: (runId: string): Draft => ({
    type: "run-error",
    atMs: 0,
    runId,
    message: "trace 'projects' could not be loaded: no recorded run yet",
  }),
};

const fit = fitRun();
const inStep1 = upTo(fit, "step-start");

describe("run-start", () => {
  it("a new runId: a fresh state, running, with the run's fields", () => {
    const next = reduce(initialState(), fit[0] as AgentEvent);
    expect(next).toMatchObject({
      runId: "fit-1",
      mode: "replay",
      source: "web",
      prompt: "What kind of work has Robin done?",
      queryId: "work",
      status: "running",
      dropped: 0,
    });
    expect(next.events).toEqual([fit[0]]);
  });

  it("a new runId during a run, while awaiting approval or after a finish: a restart", () => {
    const states = [
      inStep1,
      reduceAll(initialState(), contactRun()),
      reduceAll(initialState(), fit),
    ];
    for (const state of states) {
      const next = reduce(state, event(sample.runStart("run-new"), 0));
      expect(next).toEqual({
        ...initialState(),
        runId: "run-new",
        mode: "live",
        source: "web",
        prompt: "What has he built?",
        queryId: null,
        status: "running",
        events: next.events,
      });
      expect(next.events).toHaveLength(1);
    }
  });

  it("the same runId: ignored", () => {
    expectIgnored(inStep1, reduce(inStep1, fit[0] as AgentEvent));
  });
});

describe("gate-result", () => {
  it("during a web run with no gate yet: gate set", () => {
    const state = upTo(fit, "gate-result");
    const gate = fit[indexOf(fit, "gate-result")];
    if (gate?.type !== "gate-result") throw new Error("fit-run has a gate-result");
    expect(state.gate).toEqual({ verdict: "pass", checks: gate.checks, atMs: 840 });
  });

  it("a refusal changes nothing else", () => {
    const refused = refusedRun();
    const before = reduce(initialState(), refused[0] as AgentEvent);
    const next = reduce(before, refused[1] as AgentEvent);
    expect(next).toEqual({ ...before, gate: next.gate, events: [...before.events, refused[1]] });
    expect(next.gate?.verdict).toBe("refuse");
  });

  it("otherwise (a second one, an MCP run, idle): dropped", () => {
    expectDropped(inStep1, reduce(inStep1, event(sample.gate())));
    const mcp = reduce(initialState(), mcpRun()[0] as AgentEvent);
    expectDropped(mcp, reduce(mcp, event(sample.gate())));
    expectDropped(initialState(), reduce(initialState(), event(sample.gate())));
  });
});

describe("context-ready", () => {
  it("during the run after a pass, once: context set", () => {
    expect(upTo(fit, "context-ready").context).toEqual({
      promptChars: 33,
      toolCount: 6,
      atMs: 1180,
    });
  });

  it("otherwise (before the gate, after a refusal, a second one, idle): dropped", () => {
    const started = reduce(initialState(), fit[0] as AgentEvent);
    expectDropped(started, reduce(started, event(sample.context())));
    const refused = upTo(refusedRun(), "gate-result");
    expectDropped(refused, reduce(refused, event(sample.context())));
    expectDropped(inStep1, reduce(inStep1, event(sample.context())));
    expectDropped(initialState(), reduce(initialState(), event(sample.context())));
  });
});

describe("step-start", () => {
  it("step 1 after context, then the next number after a finished step: appended", () => {
    expect(inStep1.steps).toEqual([
      { step: 1, startMs: 1200, finishMs: null, finishReason: null, usage: null },
    ]);
    const finished = upTo(fit, "step-finish");
    const second = reduce(finished, fit[indexOf(fit, "step-start", 1)] as AgentEvent);
    expect(second.steps.map((step) => step.step)).toEqual([1, 2]);
    expect(second.steps[0]).toBe(finished.steps[0]);
  });

  it("otherwise (out of order, repeated, before context, after a refusal, MCP): dropped", () => {
    const ready = upTo(fit, "context-ready");
    expectDropped(ready, reduce(ready, event(sample.stepStart(2))));
    expectDropped(inStep1, reduce(inStep1, event(sample.stepStart(2))));
    expectDropped(inStep1, reduce(inStep1, event(sample.stepStart(1))));
    const gated = upTo(fit, "gate-result");
    expectDropped(gated, reduce(gated, event(sample.stepStart(1))));
    const refused = upTo(refusedRun(), "gate-result");
    expectDropped(refused, reduce(refused, event(sample.stepStart(1))));
    const mcp = reduce(initialState(), mcpRun()[0] as AgentEvent);
    expectDropped(mcp, reduce(mcp, event(sample.stepStart(1))));
  });
});

describe("tool-call", () => {
  it("during the open step with a new callId: an open call, in call order", () => {
    const state = upTo(fit, "tool-call", 2);
    expect(state.callOrder).toEqual(["c1", "c2", "c3"]);
    expect(state.calls.c3).toMatchObject({
      tool: "get_projects",
      step: 1,
      status: "open",
      startMs: 2420,
      endMs: null,
    });
  });

  it("an MCP run's call has no step", () => {
    const state = upTo(mcpRun(), "tool-call");
    expect(state.calls.c1).toMatchObject({ step: null, status: "open" });
  });

  it("otherwise (duplicate callId, no open step, another step's number, idle, an MCP call with a step): dropped", () => {
    const called = upTo(fit, "tool-call");
    expectDropped(called, reduce(called, event(sample.call("c1"))));
    const between = upTo(fit, "step-finish");
    expectDropped(between, reduce(between, event(sample.call("x", 1))));
    expectDropped(inStep1, reduce(inStep1, event(sample.call("x", 2))));
    expectDropped(inStep1, reduce(inStep1, event(sample.call("x", null))));
    const ready = upTo(fit, "context-ready");
    expectDropped(ready, reduce(ready, event(sample.call("x"))));
    expectDropped(initialState(), reduce(initialState(), event(sample.call("x"))));
    const mcp = reduce(initialState(), mcpRun()[0] as AgentEvent);
    expectDropped(mcp, reduce(mcp, event(sample.call("x", 1))));
  });

  it("after the run: ignored, not counted", () => {
    const done = reduceAll(initialState(), fit);
    expectIgnored(done, reduce(done, event(sample.call("late", 3))));
  });
});

describe("tool-result", () => {
  it("an open call with a matching tool: done, with the event's fields", () => {
    const called = upTo(fit, "tool-call", 2);
    const state = reduce(called, fit[indexOf(fit, "tool-result")] as AgentEvent);
    expect(state.calls.c1).toMatchObject({
      status: "done",
      endMs: 2780,
      durationMs: 380,
      summary: "1 role",
      itemCount: 1,
      sourceIds: [
        "role-solutions-architect",
        "project-agent",
        "project-knowledge-base",
        "project-booking-migration",
      ],
    });
    expect(state.calls.c2).toBe(called.calls.c2);
  });

  it("a sending call after run-finish: done, the approval sent, the run finished", () => {
    const state = reduceAll(initialState(), contactApproved());
    expect(state.status).toBe("finished");
    expect(state.approval?.state).toBe("sent");
    expect(state.calls.k1?.status).toBe("done");
    expect(state.dropped).toBe(0);
  });

  it("a call already done, error or denied: ignored, so a repeat fires nothing", () => {
    const done = upTo(fit, "tool-result");
    expectIgnored(done, reduce(done, fit[indexOf(fit, "tool-result")] as AgentEvent));
    const errored = upTo(toolErrorRun(), "tool-error");
    expectIgnored(errored, reduce(errored, event(sample.result("c1", "get_projects"))));
    const denied = reduceAll(initialState(), contactDenied());
    expectIgnored(denied, reduce(denied, event(sample.result("k1", "draft_contact"))));
  });

  it("unknown callId, a tool that does not match, a call awaiting approval: dropped", () => {
    const called = upTo(fit, "tool-call");
    expectDropped(called, reduce(called, event(sample.result("nope"))));
    expectDropped(called, reduce(called, event(sample.result("c1", "get_about"))));
    const awaiting = upTo(contactRun(), "approval-request");
    expectDropped(awaiting, reduce(awaiting, event(sample.result("k1", "draft_contact"))));
  });

  it("two calls to one tool, the first result after the second call: both land", () => {
    const events = sequence([
      ...fit.slice(0, 4).map(({ seq: _seq, ...rest }) => rest as Draft),
      sample.call("a"),
      sample.call("b"),
      sample.result("a"),
      sample.result("b"),
    ]);
    const state = reduceAll(initialState(), events);
    expect(state.calls.a?.status).toBe("done");
    expect(state.calls.b?.status).toBe("done");
    expect(state.dropped).toBe(0);
  });
});

describe("tool-error", () => {
  it("an open call: error with the event's fields; the run continues", () => {
    const run = toolErrorRun();
    const state = upTo(run, "tool-error");
    expect(state.status).toBe("running");
    expect(state.calls.c1).toMatchObject({
      status: "error",
      endMs: 2210,
      durationMs: 310,
      message: "get_projects did not answer: the projects index could not be read",
    });
    const done = reduceAll(initialState(), run);
    expect(done.status).toBe("finished");
    expect(done.dropped).toBe(0);
  });

  it("a sending call after run-finish: error, the approval failed, the run finished", () => {
    const state = reduceAll(initialState(), contactSendFailed());
    expect(state.status).toBe("finished");
    expect(state.approval?.state).toBe("failed");
    expect(state.calls.k1).toMatchObject({ status: "error", durationMs: 300 });
  });

  it("a call already error or denied: ignored", () => {
    const errored = upTo(toolErrorRun(), "tool-error");
    expectIgnored(errored, reduce(errored, event(sample.error("c1", "get_projects"))));
    const denied = reduceAll(initialState(), contactDenied());
    expectIgnored(denied, reduce(denied, event(sample.error("k1", "draft_contact"))));
  });

  it("unknown callId, a tool that does not match, a call already done: dropped", () => {
    const called = upTo(fit, "tool-result");
    expectDropped(called, reduce(called, event(sample.error("nope"))));
    expectDropped(called, reduce(called, event(sample.error("c2", "get_about"))));
    expectDropped(called, reduce(called, event(sample.error("c1", "get_roles"))));
  });
});

describe("step-finish", () => {
  it("the open step with its number: finish, reason and usage set", () => {
    expect(upTo(fit, "step-finish").steps[0]).toEqual({
      step: 1,
      startMs: 1200,
      finishMs: 2950,
      finishReason: "tool-calls",
      usage: { inputTokens: 2310, outputTokens: 96, cachedInputTokens: 1840 },
    });
  });

  it("otherwise (no open step, another number, idle): dropped", () => {
    const between = upTo(fit, "step-finish");
    expectDropped(between, reduce(between, event(sample.stepFinish(1))));
    expectDropped(inStep1, reduce(inStep1, event(sample.stepFinish(2))));
    expectDropped(initialState(), reduce(initialState(), event(sample.stepFinish(1))));
  });
});

describe("approval-request", () => {
  it("an open draft_contact call during the run: awaiting, with the draft pending", () => {
    const state = upTo(contactRun(), "approval-request");
    expect(state.calls.k1?.status).toBe("awaiting-approval");
    expect(state.approval).toEqual({
      callId: "k1",
      draft: { intent: "question", name: "", email: "", message: "" },
      state: "pending",
    });
  });

  it("otherwise (another tool, a call not open, unknown, idle): dropped", () => {
    const called = upTo(fit, "tool-call");
    expectDropped(called, reduce(called, event(sample.approvalRequest("c1"))));
    expectDropped(called, reduce(called, event(sample.approvalRequest("nope"))));
    const awaiting = upTo(contactRun(), "approval-request");
    expectDropped(awaiting, reduce(awaiting, event(sample.approvalRequest("k1"))));
    expectDropped(initialState(), reduce(initialState(), event(sample.approvalRequest("k1"))));
  });
});

describe("approval-response", () => {
  const awaiting = reduceAll(initialState(), contactRun());

  it("the run ends awaiting approval", () => {
    expect(awaiting.status).toBe("awaiting-approval");
  });

  it("approved: the call and the approval sending; the status waits for the result", () => {
    const next = reduce(awaiting, event(sample.approvalResponse("k1", true)));
    expect(next.calls.k1?.status).toBe("sending");
    expect(next.approval?.state).toBe("sending");
    expect(next.status).toBe("awaiting-approval");
  });

  it("denied: the call denied and the run done, never awaiting approval", () => {
    const next = reduceAll(initialState(), contactDenied());
    expect(next.calls.k1?.status).toBe("denied");
    expect(next.approval?.state).toBe("denied");
    expect(next.status).toBe("finished");
  });

  it("otherwise, during the run: dropped", () => {
    expectDropped(inStep1, reduce(inStep1, event(sample.approvalResponse("c1", true))));
    const called = upTo(fit, "tool-call");
    expectDropped(called, reduce(called, event(sample.approvalResponse("c1", true))));
  });

  it("a contact call awaiting approval before run-finish: dropped, approved or denied", () => {
    const pending = upTo(contactRun(), "approval-request");
    expect(pending.status).toBe("running");
    expect(pending.calls.k1?.status).toBe("awaiting-approval");
    expectDropped(pending, reduce(pending, event(sample.approvalResponse("k1", true))));
    expectDropped(pending, reduce(pending, event(sample.approvalResponse("k1", false))));
  });

  it("a second approve while the send is in flight: ignored, nothing counted", () => {
    const sending = reduce(awaiting, event(sample.approvalResponse("k1", true)));
    expectIgnored(sending, reduce(sending, event(sample.approvalResponse("k1", true))));
  });
});

describe("text-delta and block", () => {
  it("change nothing, by reference, in every status", () => {
    const states = [
      initialState(),
      inStep1,
      reduceAll(initialState(), contactRun()),
      reduceAll(initialState(), fit),
      reduceAll(initialState(), [...fit.slice(0, 5), event(sample.runError(), 5)]),
    ];
    for (const state of states) {
      expect(reduce(state, event(sample.textDelta()))).toBe(state);
      expect(reduce(state, event(sample.block()))).toBe(state);
    }
  });
});

describe("eval-result", () => {
  it("during a web run, once: eval set", () => {
    const evaluation = fit[indexOf(fit, "eval-result")];
    if (evaluation?.type !== "eval-result") throw new Error("fit-run has an eval-result");
    expect(upTo(fit, "eval-result").eval).toEqual({
      checks: evaluation.checks,
      verdict: "verified",
    });
  });

  it("otherwise (a second one, an MCP run, idle): dropped", () => {
    const evaluated = upTo(fit, "eval-result");
    expectDropped(evaluated, reduce(evaluated, event(sample.evalResult())));
    const mcp = upTo(mcpRun(), "tool-result");
    expectDropped(mcp, reduce(mcp, event(sample.evalResult())));
    expectDropped(initialState(), reduce(initialState(), event(sample.evalResult())));
  });
});

describe("run-finish", () => {
  it("with a call awaiting approval: awaiting-approval, with usage, totalMs and finishedAtMs", () => {
    const state = reduceAll(initialState(), contactRun());
    expect(state).toMatchObject({ status: "awaiting-approval", totalMs: 4, finishedAtMs: 4 });
    expect(state.usage?.steps).toBe(1);
  });

  it("otherwise during the run: finished; a call still open stays open", () => {
    const state = reduceAll(initialState(), fit);
    expect(state).toMatchObject({ status: "finished", totalMs: 6080, finishedAtMs: 6080 });
    const open = reduce(upTo(fit, "tool-call"), event(sample.runFinish()));
    expect(open.status).toBe("finished");
    expect(open.calls.c1?.status).toBe("open");
  });

  it("idle: dropped", () => {
    expectDropped(initialState(), reduce(initialState(), event(sample.runFinish())));
  });
});

describe("run-error", () => {
  it("idle: error, so a trace that fails to load surfaces as one", () => {
    const next = reduce(initialState(), event(sample.runError()));
    expect(next).toMatchObject({
      status: "error",
      errorMessage: "the stream broke",
      finishedAtMs: 18,
    });
  });

  it("during the run: every open, awaiting or sending call errors", () => {
    const open = reduce(upTo(fit, "tool-call", 1), event(sample.runError()));
    expect(open.calls.c1?.status).toBe("error");
    expect(open.calls.c2?.status).toBe("error");
    const awaiting = reduce(upTo(contactRun(), "approval-request"), event(sample.runError()));
    expect(awaiting.calls.k1?.status).toBe("error");
    expect(awaiting.approval?.state).toBe("failed");
  });

  it("after the run: ignored", () => {
    const done = reduceAll(initialState(), fit);
    expectIgnored(done, reduce(done, event(sample.runError())));
  });

  it("after the run, with the current runId: ignored, as a late arrival", () => {
    const done = reduceAll(initialState(), fit);
    expect(done.runId).toBe("fit-1");
    expectIgnored(done, reduce(done, event(sample.loaderError("fit-1"))));
    const failed = reduce(inStep1, event(sample.runError()));
    expectIgnored(failed, reduce(failed, event(sample.loaderError("fit-1"))));
  });

  it("another runId, after a finished run: a run of its own, ended in error", () => {
    const done = reduceAll(initialState(), fit);
    const loader = event(sample.loaderError("projects#2"), 0);
    const next = reduce(done, loader);
    expect(next).toEqual({
      ...initialState(),
      runId: "projects#2",
      status: "error",
      errorMessage: "trace 'projects' could not be loaded: no recorded run yet",
      finishedAtMs: 0,
      events: [loader],
    });
    expect(next.prompt).toBeNull();
    expect(next.callOrder).toEqual([]);
  });

  it("another runId, in every other status: the same fresh error state", () => {
    const states = [
      initialState(),
      upTo(fit, "tool-call", 1),
      reduceAll(initialState(), contactRun()),
      reduce(inStep1, event(sample.runError())),
    ];
    for (const state of states) {
      const next = reduce(state, event(sample.loaderError("about#7"), 0));
      expect(next).toMatchObject({ runId: "about#7", status: "error", calls: {}, approval: null });
      expect(next.events).toHaveLength(1);
    }
  });
});

describe("after run-finish or run-error", () => {
  it("everything but the contact sequence and a restart is ignored, not counted", () => {
    const ended = [
      reduceAll(initialState(), fit),
      reduceAll(initialState(), contactRun()),
      reduceAll(initialState(), contactDenied()),
      reduce(inStep1, event(sample.runError())),
    ];
    const late = [
      sample.gate(),
      sample.context(),
      sample.stepStart(4),
      sample.call("late", 4),
      sample.result("c1", "get_roles"),
      sample.stepFinish(3),
      sample.approvalRequest("k1"),
      sample.approvalResponse("c1", true),
      sample.evalResult(),
      sample.runFinish(),
      sample.runError(),
    ];
    for (const state of ended) {
      for (const draft of late) expectIgnored(state, reduce(state, event(draft)));
    }
  });
});

describe("totality", () => {
  const drafts: readonly Draft[] = [
    sample.runStart(),
    sample.gate(),
    sample.context(),
    sample.stepStart(1),
    sample.stepStart(2),
    sample.call("z", 1),
    sample.call("z", null),
    sample.result("c1", "get_roles"),
    sample.error("c2", "get_skills"),
    sample.stepFinish(1),
    sample.approvalRequest("k1"),
    sample.approvalResponse("k1", true),
    sample.approvalResponse("k1", false),
    sample.textDelta(),
    sample.block(),
    sample.evalResult(),
    sample.runFinish(),
    sample.runError(),
    sample.loaderError("loader#1"),
  ];
  const types = new Set(drafts.map((draft) => draft.type));

  it("the sweep covers every event type of the union", () => {
    expect([...types].toSorted()).toEqual(
      AgentEventSchema.options.map((option) => option.shape.type.value).toSorted(),
    );
  });

  it("every event in every status is applied, dropped or ignored, and never throws", () => {
    const states: Record<RunState["status"], RunState> = {
      idle: initialState(),
      running: upTo(fit, "tool-call"),
      "awaiting-approval": reduceAll(initialState(), contactRun()),
      finished: reduceAll(initialState(), fit),
      error: reduce(inStep1, event(sample.runError())),
    };
    for (const [status, state] of Object.entries(states)) {
      expect(state.status).toBe(status);
      for (const draft of drafts) {
        const applied = event(draft);
        const next = reduce(state, applied);
        if (next === state) continue;
        const wasDropped = next.dropped === state.dropped + 1;
        const wasApplied = next.events.at(-1) === applied;
        expect(wasDropped !== wasApplied, `${draft.type} in ${status}`).toBe(true);
        if (wasDropped) expect(next).toEqual({ ...state, dropped: state.dropped + 1 });
      }
    }
  });
});

// The fixtures that do not end finished.
const ENDS: Partial<Record<(typeof FIXTURE_NAMES)[number], string>> = {
  "contact-run": "awaiting-approval",
  "error-after-cards-run": "error",
};

describe("whole runs", () => {
  it("every run here is a valid trace of the contract", () => {
    // Fixtures are parsed when they are read, but the scripted contact run is built in code.
    expect(TraceSchema.safeParse(asTrace(contactRun())).success).toBe(true);
  });

  it("every fixture plays to the end with nothing dropped", () => {
    for (const name of FIXTURE_NAMES) {
      const state = reduceAll(initialState(), fixture(name).events);
      expect(state.status, name).toBe(ENDS[name] ?? "finished");
      expect(state.dropped, name).toBe(0);
    }
  });

  it("the main run: finished, nothing dropped, the answer channel absent from events", () => {
    const state = reduceAll(initialState(), fit);
    expect(state.status).toBe("finished");
    expect(state.dropped).toBe(0);
    expect(state.events).toEqual(
      fit.filter((event) => event.type !== "text-delta" && event.type !== "block"),
    );
    expect(state.steps).toHaveLength(3);
    expect(state.callOrder).toEqual(["c1", "c2", "c3", "c4"]);
  });

  it("a refused gate: finished with the gate and nothing else", () => {
    const state = reduceAll(initialState(), refusedRun());
    expect(state).toMatchObject({ status: "finished", context: null, steps: [], callOrder: [] });
    expect(state.gate?.verdict).toBe("refuse");
    expect(state.usage?.steps).toBe(0);
  });

  it("an MCP run: one call, no gate, no context, no steps", () => {
    const state = reduceAll(initialState(), mcpRun());
    expect(state).toMatchObject({ status: "finished", source: "mcp", gate: null, steps: [] });
    expect(state.calls.c1?.status).toBe("done");
    expect(state.dropped).toBe(0);
  });

  it("an untouched call keeps its object while others change", () => {
    const afterFirst = upTo(fit, "tool-result");
    const afterSecond = reduce(afterFirst, fit[indexOf(fit, "tool-result", 1)] as AgentEvent);
    expect(afterSecond.calls.c1).toBe(afterFirst.calls.c1);
  });
});
