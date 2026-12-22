import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { evaluate } from "../../src/lib/agent/evaluator";
import { gate } from "../../src/lib/agent/gate";
import { createRunLedger, type RunLedger } from "../../src/lib/agent/ledger";
import { type EvaluateInput, INPUT_REFUSED, ONE_DRAFT } from "../../src/lib/agent/live-adapter";
import { resultFacts } from "../../src/lib/agent/results";
import {
  draftContact,
  getAbout,
  getLab,
  getProjects,
  getRoles,
  getSkills,
} from "../../src/lib/agent/tools";
import { reduceAll } from "../../src/lib/run/reducer";
import { initialState } from "../../src/lib/run/state";
import { drawerStatus, gateCard, runStateLabel } from "../../src/lib/run/selectors";
import config from "../sample-site/agent.config";
import {
  EvalCheckNameSchema,
  GateCheckNameSchema,
  TraceSchema,
  toolSchemas,
  type AgentEvent,
  type AnswerCard,
  type FinishReason,
  type ToolName,
} from "../../src/lib/schema";

// Ties the refusal and failure fixtures to the real gate and evaluator. A trace does not hold what
// the tools returned, so the real tools run again over the fixture's inputs. They never return an
// invalid output, so the test breaks `itemCount` to plant one.

const OUTPUT_MISMATCH = "the tool's output did not match its schema";

const LIMITS = {
  maxSteps: config.model.maxSteps,
  maxOutputTokens: config.model.maxOutputTokens,
} as const;

const RUNS: Record<ToolName, (input: never) => Promise<unknown>> = {
  get_about: getAbout,
  get_skills: getSkills,
  get_projects: getProjects,
  get_roles: getRoles,
  get_lab: getLab,
  // The traces' drafts carry no message, so the question changes nothing here.
  draft_contact: (input: Parameters<typeof draftContact>[0]) =>
    draftContact(input, { question: "" }),
};

function trace(name: string): readonly AgentEvent[] {
  const raw: unknown = JSON.parse(
    readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), "utf8"),
  );
  return TraceSchema.parse(raw).events;
}

async function run(tool: ToolName, input: unknown): Promise<unknown> {
  const parsed = toolSchemas[tool].input.parse(input);
  return RUNS[tool](parsed as never);
}

// What the evaluator received for this run, rebuilt from its events.
async function seamInput(events: readonly AgentEvent[]): Promise<EvaluateInput> {
  const ledger: RunLedger = createRunLedger();
  const calls = new Map<string, { tool: ToolName; input: unknown }>();
  const cards: AnswerCard[] = [];
  const steps: { finishReason: FinishReason; outputTokens: number | null }[] = [];
  let text = "";
  let refused = 0;
  let final: FinishReason | null = null;

  for (const event of events) {
    switch (event.type) {
      case "tool-call":
        calls.set(event.callId, { tool: event.tool, input: event.input });
        break;
      case "tool-result":
      case "approval-request": {
        const call = calls.get(event.callId);
        if (call === undefined) throw new Error(`${event.callId} has no call`);
        const output = await run(call.tool, call.input);
        if (event.type === "tool-result") {
          expect(resultFacts(call.tool, output)?.sourceIds, event.callId).toEqual(event.sourceIds);
        }
        const durationMs = event.type === "tool-result" ? event.durationMs : 0;
        ledger.record(event.callId, call.tool, call.input, output, durationMs);
        break;
      }
      case "tool-error": {
        const call = calls.get(event.callId);
        if (call === undefined) throw new Error(`${event.callId} has no call`);
        if (event.message === INPUT_REFUSED) {
          // The SDK refused the input before the tool ran: no ledger entry, only the count.
          refused += 1;
        } else if (event.message === ONE_DRAFT) {
          // The tool drafted; the adapter refused a second approval in one run.
          refused += 1;
          ledger.record(
            event.callId,
            call.tool,
            call.input,
            await run(call.tool, call.input),
            event.durationMs,
          );
        } else if (event.message === OUTPUT_MISMATCH) {
          const output = await run(call.tool, call.input);
          if (typeof output !== "object" || output === null) throw new Error("not an object");
          ledger.record(
            event.callId,
            call.tool,
            call.input,
            { ...output, itemCount: -1 },
            event.durationMs,
          );
        } else {
          ledger.fail(
            event.callId,
            call.tool,
            call.input,
            new Error(event.message),
            event.durationMs,
          );
        }
        break;
      }
      case "block":
        cards.push(event.block);
        break;
      case "text-delta":
        text += event.text;
        break;
      case "step-finish":
        steps.push({ finishReason: event.finishReason, outputTokens: event.usage.outputTokens });
        break;
      case "run-finish":
        final = event.usage.finishReason;
        break;
      default:
        break;
    }
  }
  if (final === null) throw new Error("the run has no final finish reason");
  return { cards, text, ledger: ledger.snapshot(), steps, final, refused };
}

function evalResult(events: readonly AgentEvent[]): Extract<AgentEvent, { type: "eval-result" }> {
  const found = events.find(
    (event): event is Extract<AgentEvent, { type: "eval-result" }> => event.type === "eval-result",
  );
  if (found === undefined) throw new Error("the run has no eval-result");
  return found;
}

function gateResult(events: readonly AgentEvent[]): Extract<AgentEvent, { type: "gate-result" }> {
  const found = events.find(
    (event): event is Extract<AgentEvent, { type: "gate-result" }> => event.type === "gate-result",
  );
  if (found === undefined) throw new Error("the run has no gate-result");
  return found;
}

function promptOf(events: readonly AgentEvent[]): string {
  const start = events[0];
  if (start?.type !== "run-start") throw new Error("the run does not open with run-start");
  return start.prompt;
}

const GATE_LIMITS = { maxPromptChars: config.model.maxPromptChars } as const;

// The checks each fixture fails. The length fixture is a whitespace-only prompt, which has no topic
// word either.
const GATE_FAILS: Record<string, readonly string[]> = {
  length: ["length", "on-topic"],
  injection: ["injection"],
  "on-topic": ["on-topic"],
  "personal-data": ["personal-data"],
};

describe("the gate fixtures", () => {
  it.each(GateCheckNameSchema.options)(
    "gate-%s-run: the gate over its prompt returns exactly its gate-result",
    (check) => {
      const events = trace(`gate-${check}-run`);
      const shown = gateResult(events);
      const result = gate(promptOf(events), GATE_LIMITS);
      expect(result).toEqual({ verdict: shown.verdict, checks: shown.checks });
      expect(result.verdict).toBe("refuse");
      expect(result.checks.filter((one) => !one.pass).map((one) => one.name)).toEqual(
        GATE_FAILS[check],
      );
    },
  );

  it.each([
    "fit-run",
    "tool-error-run",
    "contact-run",
    "declined-run",
    ...EvalCheckNameSchema.options.map((c) => `eval-${c}-run`),
  ])("%s: a fixture whose gate passed is what the gate returns too", (name) => {
    const events = trace(name);
    const shown = gateResult(events);
    expect(gate(promptOf(events), GATE_LIMITS)).toEqual({
      verdict: shown.verdict,
      checks: shown.checks,
    });
    expect(shown.verdict).toBe("pass");
  });

  it.each(GateCheckNameSchema.options)(
    "gate-%s-run: the board refuses the run and names the first failing check",
    (check) => {
      const events = trace(`gate-${check}-run`);
      const state = reduceAll(initialState(), events);
      const first = gateResult(events).checks.find((one) => !one.pass);
      if (first === undefined) throw new Error("no failing check");
      expect(first.name).toBe(check);
      expect(gateCard(state)).toMatchObject({ s: "refuse", verdict: `refused · ${check}` });
      expect(runStateLabel(state)).toEqual({ s: "done", text: "refused" });
      expect(drawerStatus(state)).toBe(`refused · ${check}: ${first.detail}`);
    },
  );
});

describe("the evaluator fixtures", () => {
  it.each(EvalCheckNameSchema.options)(
    "eval-%s-run: the evaluator over its events returns exactly its eval-result",
    async (check) => {
      const events = trace(`eval-${check}-run`);
      const shown = evalResult(events);
      const result = evaluate({ ...(await seamInput(events)), limits: LIMITS });
      expect(result).toEqual({ checks: shown.checks, verdict: shown.verdict });
      expect(result.checks.filter((one) => !one.pass).map((one) => one.name)).toEqual([check]);
    },
  );

  it.each(["fit-run", "tool-error-run", "contact-run"])(
    "%s: a verified fixture is what the evaluator returns too",
    async (name) => {
      const events = trace(name);
      const shown = evalResult(events);
      const result = evaluate({ ...(await seamInput(events)), limits: LIMITS });
      expect(result).toEqual({ checks: shown.checks, verdict: shown.verdict });
      expect(result.verdict).toBe("verified");
    },
  );

  it.each(EvalCheckNameSchema.options)(
    "eval-%s-run: the board names the failing check and says what it found",
    (check) => {
      const events = trace(`eval-${check}-run`);
      const state = reduceAll(initialState(), events);
      const failed = evalResult(events).checks.find((one) => !one.pass);
      if (failed === undefined) throw new Error("no failing check");
      expect(state.eval?.verdict).toBe(check === "tool-use" ? "ungrounded" : "failed");
      expect(runStateLabel(state)).toEqual({
        s: "error",
        text: check === "tool-use" ? "answered · ungrounded" : "answered · failed checks",
      });
      expect(drawerStatus(state)).toBe(
        check === "tool-use"
          ? `ungrounded · ${failed.detail}`
          : `failed · ${check}: ${failed.detail}`,
      );
    },
  );

  // The provider declined this run. The evaluator's verdict is `ungrounded`, but the page says the
  // run was declined and names the completion check.
  it("declined-run: the evaluator over its events returns exactly its eval-result", async () => {
    const events = trace("declined-run");
    const shown = evalResult(events);
    const result = evaluate({ ...(await seamInput(events)), limits: LIMITS });
    expect(result).toEqual({ checks: shown.checks, verdict: shown.verdict });
    expect(result.checks.filter((one) => !one.pass).map((one) => one.name)).toEqual([
      "tool-use",
      "completion",
    ]);
    expect(result.verdict).toBe("ungrounded");
  });

  it("declined-run: the board says the model declined and names the completion check", () => {
    const events = trace("declined-run");
    const state = reduceAll(initialState(), events);
    const completion = evalResult(events).checks.find((one) => one.name === "completion");
    if (completion === undefined) throw new Error("no completion check");
    expect(completion.detail).toMatch(/^final reason content-filter · /);
    expect(runStateLabel(state)).toEqual({ s: "done", text: "declined" });
    expect(drawerStatus(state)).toBe(`declined · completion: ${completion.detail}`);
  });
});
