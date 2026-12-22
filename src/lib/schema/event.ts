import * as z from "zod";
import { AnswerCardSchema } from "./card";
import { ERROR_MESSAGE_MAX, MAX_PROMPT_CHARS, MAX_STEPS, RUN_ID_MAX } from "./limits";
import { ContactDraftSchema } from "./request";
import {
  CallIdSchema,
  FinishReasonSchema,
  GateCheckNameSchema,
  IdSchema,
  QueryIdSchema,
  SampleSchema,
  StepSchema,
  TokenCountSchema,
  ToolNameSchema,
  VerdictSchema,
} from "./shared";
import type { ToolName } from "./shared";

// `seq` is the event's position in the run and `atMs` its offset from run-start. Both are recorded
// when the event is produced and never computed at play time.
const eventBase = {
  seq: z.number().int().nonnegative(),
  atMs: z.number().int().nonnegative(),
};

export const TOOL_CALL_INPUT_MAX_CHARS = 4096;

function serialisedLength(value: unknown): number | null {
  try {
    const json = JSON.stringify(value);
    return json === undefined ? null : json.length;
  } catch {
    return null;
  }
}

// Unknown on purpose: the trace keeps what the model sent, malformed or not, and the tool's own
// input schema parses it before anything reads it. An input over the cap is recorded as null.
export const ToolCallInputSchema = z.unknown().refine(
  (value) => {
    const length = serialisedLength(value);
    return length !== null && length <= TOOL_CALL_INPUT_MAX_CHARS;
  },
  {
    message: `the input must serialise to JSON of at most ${TOOL_CALL_INPUT_MAX_CHARS} characters`,
  },
);

export const GateCheckSchema = z.strictObject({
  name: GateCheckNameSchema,
  pass: z.boolean(),
  // What the check compared. It must never repeat personal data.
  detail: z.string().min(1).max(160),
});

export const EvalCheckNameSchema = z.enum(["schema", "grounding", "tool-use", "completion"]);

export const EvalCheckSchema = z.strictObject({
  name: EvalCheckNameSchema,
  pass: z.boolean(),
  detail: z.string().min(1).max(300),
});

export const StepUsageSchema = z.strictObject({
  inputTokens: TokenCountSchema,
  outputTokens: TokenCountSchema,
  // Tokens of this step's input read from the provider's cache; null when it reported none.
  cachedInputTokens: TokenCountSchema,
});

export const RunUsageSchema = z.strictObject({
  inputTokens: TokenCountSchema,
  outputTokens: TokenCountSchema,
  steps: z.number().int().min(0).max(MAX_STEPS),
  // Null when no model step ran: a refused gate, an MCP call.
  finishReason: FinishReasonSchema.nullable(),
});

function namesEachCheckOnce(
  names: readonly string[],
  expected: readonly string[],
  ctx: z.RefinementCtx,
): void {
  for (const name of expected) {
    const count = names.filter((candidate) => candidate === name).length;
    if (count !== 1) {
      ctx.addIssue({
        code: "custom",
        path: ["checks"],
        message: `check '${name}' must appear exactly once, found ${count}`,
      });
    }
  }
}

const RunIdSchema = z.string().min(1).max(RUN_ID_MAX);

export const RunStartEventSchema = z.strictObject({
  type: z.literal("run-start"),
  ...eventBase,
  runId: RunIdSchema,
  mode: z.enum(["replay", "live"]),
  source: z.enum(["web", "mcp"]),
  // May be empty: the gate refuses such a prompt, and the run must be able to say what it was
  // given.
  prompt: z.string().max(MAX_PROMPT_CHARS),
  queryId: QueryIdSchema.nullable(),
});

export const GateResultEventSchema = z
  .strictObject({
    type: z.literal("gate-result"),
    ...eventBase,
    verdict: z.enum(["pass", "refuse"]),
    checks: z.array(GateCheckSchema).length(GateCheckNameSchema.options.length),
  })
  .superRefine((event, ctx) => {
    namesEachCheckOnce(
      event.checks.map((check) => check.name),
      GateCheckNameSchema.options,
      ctx,
    );
    const expected = event.checks.every((check) => check.pass) ? "pass" : "refuse";
    if (event.verdict !== expected) {
      ctx.addIssue({
        code: "custom",
        path: ["verdict"],
        message: `the checks give '${expected}', not '${event.verdict}'`,
      });
    }
  });

export const ContextReadyEventSchema = z.strictObject({
  type: z.literal("context-ready"),
  ...eventBase,
  promptChars: z.number().int().min(0).max(MAX_PROMPT_CHARS),
  toolCount: z.number().int().min(0).max(ToolNameSchema.options.length),
});

export const StepStartEventSchema = z.strictObject({
  type: z.literal("step-start"),
  ...eventBase,
  step: StepSchema,
});

export const ToolCallEventSchema = z.strictObject({
  type: z.literal("tool-call"),
  ...eventBase,
  callId: CallIdSchema,
  // Null on an MCP call, which has no model step.
  step: StepSchema.nullable(),
  tool: ToolNameSchema,
  input: ToolCallInputSchema,
});

export const ToolResultEventSchema = z.strictObject({
  type: z.literal("tool-result"),
  ...eventBase,
  callId: CallIdSchema,
  tool: ToolNameSchema,
  summary: z.string().min(1).max(160),
  durationMs: z.number().int().nonnegative(),
  itemCount: z.number().int().nonnegative(),
  // The content ids the tool returned, which the grounding check compares with.
  sourceIds: z.array(IdSchema).max(50).readonly(),
});

export const ToolErrorEventSchema = z.strictObject({
  type: z.literal("tool-error"),
  ...eventBase,
  callId: CallIdSchema,
  tool: ToolNameSchema,
  message: z.string().min(1).max(300),
  durationMs: z.number().int().nonnegative(),
});

export const StepFinishEventSchema = z.strictObject({
  type: z.literal("step-finish"),
  ...eventBase,
  step: StepSchema,
  finishReason: FinishReasonSchema,
  usage: StepUsageSchema,
});

export const ApprovalRequestEventSchema = z.strictObject({
  type: z.literal("approval-request"),
  ...eventBase,
  callId: CallIdSchema,
  tool: z.literal("draft_contact"),
  draft: ContactDraftSchema,
});

export const ApprovalResponseEventSchema = z.strictObject({
  type: z.literal("approval-response"),
  ...eventBase,
  callId: CallIdSchema,
  approved: z.boolean(),
});

export const TextDeltaEventSchema = z.strictObject({
  type: z.literal("text-delta"),
  ...eventBase,
  text: z.string().min(1).max(1000),
});

export const BlockEventSchema = z.strictObject({
  type: z.literal("block"),
  ...eventBase,
  block: AnswerCardSchema,
});

export const EvalResultEventSchema = z
  .strictObject({
    type: z.literal("eval-result"),
    ...eventBase,
    checks: z.array(EvalCheckSchema).length(EvalCheckNameSchema.options.length),
    verdict: VerdictSchema,
  })
  .superRefine((event, ctx) => {
    namesEachCheckOnce(
      event.checks.map((check) => check.name),
      EvalCheckNameSchema.options,
      ctx,
    );
    const failed = (name: string): boolean =>
      event.checks.some((check) => check.name === name && !check.pass);
    const expected = failed("tool-use")
      ? "ungrounded"
      : event.checks.some((check) => !check.pass)
        ? "failed"
        : "verified";
    if (event.verdict !== expected) {
      ctx.addIssue({
        code: "custom",
        path: ["verdict"],
        message: `the checks give '${expected}', not '${event.verdict}'`,
      });
    }
  });

export const RunFinishEventSchema = z.strictObject({
  type: z.literal("run-finish"),
  ...eventBase,
  usage: RunUsageSchema,
  totalMs: z.number().int().nonnegative(),
});

export const RunErrorEventSchema = z.strictObject({
  type: z.literal("run-error"),
  ...eventBase,
  // Set only when a recording could not be loaded, which is a run of its own.
  runId: RunIdSchema.optional(),
  message: z.string().min(1).max(ERROR_MESSAGE_MAX),
});

export const AgentEventSchema = z.discriminatedUnion("type", [
  RunStartEventSchema,
  GateResultEventSchema,
  ContextReadyEventSchema,
  StepStartEventSchema,
  ToolCallEventSchema,
  ToolResultEventSchema,
  ToolErrorEventSchema,
  StepFinishEventSchema,
  ApprovalRequestEventSchema,
  ApprovalResponseEventSchema,
  TextDeltaEventSchema,
  BlockEventSchema,
  EvalResultEventSchema,
  RunFinishEventSchema,
  RunErrorEventSchema,
]);

export type GateCheck = z.infer<typeof GateCheckSchema>;
export type EvalCheckName = z.infer<typeof EvalCheckNameSchema>;
export type EvalCheck = z.infer<typeof EvalCheckSchema>;
export type StepUsage = z.infer<typeof StepUsageSchema>;
export type RunUsage = z.infer<typeof RunUsageSchema>;
export type RunStartEvent = z.infer<typeof RunStartEventSchema>;
export type GateResultEvent = z.infer<typeof GateResultEventSchema>;
export type ContextReadyEvent = z.infer<typeof ContextReadyEventSchema>;
export type StepStartEvent = z.infer<typeof StepStartEventSchema>;
export type ToolCallEvent = z.infer<typeof ToolCallEventSchema>;
export type ToolResultEvent = z.infer<typeof ToolResultEventSchema>;
export type ToolErrorEvent = z.infer<typeof ToolErrorEventSchema>;
export type StepFinishEvent = z.infer<typeof StepFinishEventSchema>;
export type ApprovalRequestEvent = z.infer<typeof ApprovalRequestEventSchema>;
export type ApprovalResponseEvent = z.infer<typeof ApprovalResponseEventSchema>;
export type TextDeltaEvent = z.infer<typeof TextDeltaEventSchema>;
export type BlockEvent = z.infer<typeof BlockEventSchema>;
export type EvalResultEvent = z.infer<typeof EvalResultEventSchema>;
export type RunFinishEvent = z.infer<typeof RunFinishEventSchema>;
export type RunErrorEvent = z.infer<typeof RunErrorEventSchema>;
export type AgentEvent = z.infer<typeof AgentEventSchema>;
export type AgentEventType = AgentEvent["type"];

type Issue = {
  readonly index: number;
  readonly path?: readonly PropertyKey[];
  readonly message: string;
};

interface CallRecord {
  readonly tool: ToolName;
  settled: boolean;
  approval: boolean;
}

function isTerminal(event: AgentEvent): boolean {
  return event.type === "run-finish" || event.type === "run-error";
}

function checkNoModelRan(event: RunFinishEvent, why: string, issues: Issue[], index: number): void {
  const { usage } = event;
  if (
    usage.steps !== 0 ||
    usage.inputTokens !== null ||
    usage.outputTokens !== null ||
    usage.finishReason !== null
  ) {
    issues.push({
      index,
      path: ["usage"],
      message: `${why}: run-finish needs steps 0 and null token counts and finish reason`,
    });
  }
}

function mcpOrder(events: readonly AgentEvent[], issues: Issue[]): void {
  const expected = ["run-start", "tool-call", "tool-result|tool-error", "run-finish"];
  if (events.length !== expected.length) {
    issues.push({
      index: 0,
      message: `an MCP run is exactly ${expected.join(", ")}; found ${events.length} events`,
    });
  }
  const [, call, result, finish] = events;
  if (call?.type !== "tool-call") {
    issues.push({ index: 1, path: ["type"], message: "an MCP run's second event is tool-call" });
  } else if (call.step !== null) {
    issues.push({
      index: 1,
      path: ["step"],
      message: "an MCP call has no step: step must be null",
    });
  }
  if (result?.type !== "tool-result" && result?.type !== "tool-error") {
    issues.push({
      index: 2,
      path: ["type"],
      message: "an MCP run's third event is tool-result or tool-error",
    });
  } else if (
    call?.type === "tool-call" &&
    (result.callId !== call.callId || result.tool !== call.tool)
  ) {
    issues.push({
      index: 2,
      path: ["callId"],
      message: "the result must answer the MCP run's call",
    });
  }
  if (finish?.type !== "run-finish") {
    issues.push({ index: 3, path: ["type"], message: "an MCP run's last event is run-finish" });
  } else {
    checkNoModelRan(finish, "an MCP run has no model", issues, 3);
  }
}

type Phase = "gate" | "refused" | "context" | "between" | "step" | "evaluated" | "over";

const WHERE: Record<Phase, string> = {
  gate: "before gate-result",
  refused: "after a refused gate",
  context: "before context-ready",
  between: "between steps",
  step: "inside a step",
  evaluated: "between eval-result and run-finish",
  over: "after the terminal event",
};

function webOrder(events: readonly AgentEvent[], issues: Issue[]): void {
  let phase: Phase = "gate";
  let lastStep = 0;
  let stepFinishes = 0;
  const calls = new Map<string, CallRecord>();
  // A call that returned a result, and a draft that asked for approval, kept apart: a content card
  // is vouched for only by a result, and a draft card only by an approval request.
  const resulted = new Set<string>();
  const drafted = new Set<string>();

  events.forEach((event, index) => {
    if (index === 0) return;
    const fail = (message: string, path: readonly PropertyKey[] = ["type"]): void => {
      issues.push({ index, path, message });
    };

    // TraceSchema reports this one itself.
    if (event.type === "approval-response") return;
    if (event.type === "run-error") {
      phase = "over";
      return;
    }

    switch (event.type) {
      case "run-start":
        fail("run-start comes only first");
        return;
      case "gate-result":
        if (phase !== "gate") fail("gate-result comes once, next after run-start");
        else phase = event.verdict === "pass" ? "context" : "refused";
        return;
      case "context-ready":
        if (phase !== "context") fail("context-ready comes once, next after a passed gate");
        else phase = "between";
        return;
      case "step-start":
        if (phase !== "between") fail("step-start must follow context-ready or a closed step");
        else if (event.step !== lastStep + 1) {
          fail(`steps count up by one: expected step ${lastStep + 1}`, ["step"]);
        } else {
          lastStep = event.step;
          phase = "step";
        }
        return;
      case "step-finish":
        if (phase !== "step" || event.step !== lastStep) {
          fail("step-finish must close the open step");
        } else {
          stepFinishes += 1;
          phase = "between";
        }
        return;
      case "eval-result":
        if (phase !== "between" || lastStep === 0) {
          fail("eval-result comes after the last step-finish");
        } else phase = "evaluated";
        return;
      case "run-finish":
        if (phase === "refused") {
          checkNoModelRan(event, "a refused gate runs no model", issues, index);
        } else if (phase !== "evaluated") {
          fail("run-finish must follow eval-result, or a refused gate");
        } else if (event.usage.steps !== stepFinishes) {
          fail(`usage.steps is ${event.usage.steps} but ${stepFinishes} steps finished`, [
            "usage",
            "steps",
          ]);
        }
        phase = "over";
        return;
      default:
        break;
    }

    if (phase !== "step" && phase !== "between") {
      fail(`'${event.type}' cannot come ${WHERE[phase]}`);
      return;
    }

    switch (event.type) {
      case "tool-call":
        if (phase !== "step") fail("a tool-call belongs to an open step");
        else if (event.step !== lastStep)
          fail(`the call's step must be the open step, ${lastStep}`, ["step"]);
        if (calls.has(event.callId)) fail(`callId '${event.callId}' is used twice`, ["callId"]);
        else calls.set(event.callId, { tool: event.tool, settled: false, approval: false });
        return;
      case "tool-result":
      case "tool-error":
      case "approval-request": {
        const call = calls.get(event.callId);
        if (call === undefined) {
          fail(`callId '${event.callId}' has no earlier tool-call`, ["callId"]);
          return;
        }
        if (call.tool !== event.tool) {
          fail(`the call was '${call.tool}', not '${event.tool}'`, ["tool"]);
          return;
        }
        if (call.settled || call.approval) {
          // A draft's result is the visitor's decision: the browser emits it and it is not
          // recorded.
          fail(`call '${event.callId}' already has its result`, ["callId"]);
          return;
        }
        if (event.type === "approval-request") call.approval = true;
        else call.settled = true;
        if (event.type === "tool-result") resulted.add(event.callId);
        else if (event.type === "approval-request") drafted.add(event.callId);
        return;
      }
      case "block": {
        const { block } = event;
        // A content card's id is `<callId>-<n>`. Only the trailing digits are the index, so a call
        // `a` cannot vouch for a card `a-b-0` that call `a-b` built.
        const owner = /^(.+)-\d+$/.exec(block.id)?.[1];
        const from =
          block.card === "draft"
            ? drafted.has(block.callId)
            : owner !== undefined && resulted.has(owner);
        if (!from) fail("a block follows the result it was built from", ["block", "id"]);
        return;
      }
      default:
        return;
    }
  });
}

export const TraceSchema = z
  .strictObject({
    queryId: QueryIdSchema,
    recordedAt: z.iso.date(),
    // The config's model id; null for an MCP recording, where no model ran.
    model: z.string().min(1).nullable(),
    prompt: z.string().max(MAX_PROMPT_CHARS),
    // True when the run was written by hand. The badge then says so instead of showing a date,
    // which would claim that the run happened.
    sample: SampleSchema.optional(),
    events: z.array(AgentEventSchema).min(3),
  })
  .superRefine((trace, ctx) => {
    const { events } = trace;
    const issues: Issue[] = [];

    events.forEach((event, index) => {
      if (event.seq !== index) {
        issues.push({ index, path: ["seq"], message: `seq must be ${index}, found ${event.seq}` });
      }
      const previous = events[index - 1];
      if (previous !== undefined && event.atMs < previous.atMs) {
        issues.push({
          index,
          path: ["atMs"],
          message: `atMs must not decrease: ${event.atMs} follows ${previous.atMs}`,
        });
      }
      if (event.type === "approval-response") {
        issues.push({
          index,
          path: ["type"],
          message: "approval-response is the human's, added after run-finish, and never recorded",
        });
      }
      if (event.type === "run-error" && event.runId !== undefined) {
        issues.push({
          index,
          path: ["runId"],
          message:
            "a recorded run-error carries no runId: only the loader's failure is a run of its own",
        });
      }
      if (isTerminal(event) && index !== events.length - 1) {
        issues.push({ index, path: ["type"], message: `nothing follows '${event.type}'` });
      }
    });

    const first = events[0];
    const last = events.at(-1);
    if (last !== undefined && !isTerminal(last)) {
      issues.push({
        index: events.length - 1,
        path: ["type"],
        message: `the last event must be 'run-finish' or 'run-error', found '${last.type}'`,
      });
    }

    if (first?.type !== "run-start") {
      issues.push({ index: 0, path: ["type"], message: "the first event must be 'run-start'" });
    } else {
      if (first.mode !== "replay") {
        issues.push({ index: 0, path: ["mode"], message: "a trace's run-start has mode 'replay'" });
      }
      if (first.prompt !== trace.prompt) {
        issues.push({
          index: 0,
          path: ["prompt"],
          message: "run-start's prompt must equal the trace's",
        });
      }
      if (first.queryId !== trace.queryId) {
        issues.push({
          index: 0,
          path: ["queryId"],
          message: "run-start's queryId must equal the trace's",
        });
      }
      if ((first.source === "mcp") !== (trace.model === null)) {
        ctx.addIssue({
          code: "custom",
          path: ["model"],
          message: "model is null exactly for an MCP recording",
        });
      }
      if (first.source === "mcp") mcpOrder(events, issues);
      else webOrder(events, issues);
    }

    for (const issue of issues) {
      ctx.addIssue({
        code: "custom",
        path: ["events", issue.index, ...(issue.path ?? [])],
        message: issue.message,
      });
    }
  });

export type Trace = z.infer<typeof TraceSchema>;
