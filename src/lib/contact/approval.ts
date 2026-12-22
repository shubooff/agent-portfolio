import type { RunState } from "@/lib/run/state";
import {
  type AgentEvent,
  type ApprovalResponseEvent,
  type ContactDraft,
  type ContactRequest,
  ContactRequestSchema,
  type DraftIntent,
  type ToolErrorEvent,
  type ToolResultEvent,
} from "@/lib/schema";
import { type ContactOutcome, failureOf } from "./endpoint";

// Answers the draft card's approval with the events that follow `run-finish`: the visitor's
// `approval-response`, then the send's `tool-result` or `tool-error`. Both continue the run's own
// `seq` and `atMs`.

export const FORM_FIELDS = ["name", "email", "message"] as const;
export type FormField = (typeof FORM_FIELDS)[number];
export type ContactForm = Readonly<Record<FormField, string>>;

export function formOf(draft: ContactDraft): ContactForm {
  return { name: draft.name, email: draft.email, message: draft.message };
}

// The body for `POST /api/contact`, or null while the form is not valid.
export function contactRequest(
  form: ContactForm,
  intent: DraftIntent | null,
): ContactRequest | null {
  const parsed = ContactRequestSchema.safeParse({ ...form, intent });
  return parsed.success ? parsed.data : null;
}

export function invalidFields(form: ContactForm): ReadonlySet<FormField> {
  const parsed = ContactRequestSchema.safeParse({ ...form, intent: null });
  const fields = new Set<FormField>();
  if (parsed.success) return fields;
  for (const issue of parsed.error.issues) {
    const field = FORM_FIELDS.find((name) => name === issue.path[0]);
    if (field !== undefined) fields.add(field);
  }
  return fields;
}

// The field to focus when the approval is raised, or null when the form is valid.
export function firstInvalid(form: ContactForm): FormField | null {
  const invalid = invalidFields(form);
  return FORM_FIELDS.find((field) => invalid.has(field)) ?? null;
}

// The approval a visitor may answer: the run has ended and nothing is decided yet.
export type Pending = {
  readonly runId: string;
  readonly callId: string;
  readonly intent: DraftIntent;
  // The last event's `seq` and the run's end, which the events below continue from.
  readonly seq: number;
  readonly baseMs: number;
};

export function pendingApproval(run: RunState): Pending | null {
  const { approval, runId, finishedAtMs } = run;
  const last = run.events.at(-1);
  if (
    run.status !== "awaiting-approval" ||
    approval?.state !== "pending" ||
    runId === null ||
    finishedAtMs === null ||
    last === undefined
  ) {
    return null;
  }
  return {
    runId,
    callId: approval.callId,
    intent: approval.draft.intent,
    seq: last.seq,
    baseMs: finishedAtMs,
  };
}

function offset(pending: Pending, elapsedMs: number): number {
  return pending.baseMs + Math.max(0, Math.round(elapsedMs));
}

export function approvalResponseEvent(
  pending: Pending,
  approved: boolean,
  elapsedMs: number,
): ApprovalResponseEvent {
  return {
    type: "approval-response",
    seq: pending.seq + 1,
    atMs: offset(pending, elapsedMs),
    callId: pending.callId,
    approved,
  };
}

// The longest `tool-result.summary` the event schema accepts. The server's message may be longer.
const SUMMARY_MAX = 160;

// `elapsedMs` counts from when the card showed the approval; `durationMs` is the request's own
// time.
export function outcomeEvent(
  pending: Pending,
  outcome: ContactOutcome,
  elapsedMs: number,
  durationMs: number,
): ToolResultEvent | ToolErrorEvent {
  const base = {
    seq: pending.seq + 2,
    atMs: offset(pending, elapsedMs),
    callId: pending.callId,
    tool: "draft_contact" as const,
    durationMs: Math.max(0, Math.round(durationMs)),
  };
  return outcome.sent
    ? {
        type: "tool-result",
        ...base,
        summary: outcome.message.slice(0, SUMMARY_MAX),
        itemCount: 0,
        sourceIds: [],
      }
    : { type: "tool-error", ...base, message: outcome.message };
}

export type ApprovalDeps = {
  readonly apply: (event: AgentEvent) => void;
  readonly getRun: () => RunState;
  // The browser's monotonic clock.
  readonly now: () => number;
  // When the card first showed the approval, on that clock.
  readonly shownAt: number;
  readonly post: (request: ContactRequest) => Promise<ContactOutcome>;
  // How long the approved call's ticket animates. The outcome is held until it has landed.
  readonly holdMs: number;
  readonly wait: (ms: number) => Promise<void>;
  // Shown when a send fails without a message of its own.
  readonly noReason: string;
};

export type ApprovalResult = "sent" | "failed" | "denied" | "ignored";

// Sends the form if an approval is pending and the form is valid. It never rejects: a `post` that
// throws becomes a failed send. The outcome is dropped if another run has replaced the approved
// one. `intent` overrides the draft's own, for a form carried over by `Start again`.
export async function approve(
  deps: ApprovalDeps,
  form: ContactForm,
  intent?: DraftIntent,
): Promise<ApprovalResult> {
  const pending = pendingApproval(deps.getRun());
  if (pending === null) return "ignored";
  const request = contactRequest(form, intent ?? pending.intent);
  if (request === null) return "ignored";
  const decidedAt = deps.now();
  deps.apply(approvalResponseEvent(pending, true, decidedAt - deps.shownAt));
  if (deps.getRun().approval?.state !== "sending") return "ignored";
  // `await` inside `try` also catches a `post` that throws before it returns a promise.
  let outcome: ContactOutcome;
  try {
    outcome = await deps.post(request);
  } catch (error: unknown) {
    outcome = failureOf(error, deps.noReason);
  }
  const answeredAt = deps.now();
  const releaseAt = decidedAt + deps.holdMs;
  if (answeredAt < releaseAt) {
    try {
      await deps.wait(releaseAt - answeredAt);
    } catch {
      // The hold only decides when the answer shows.
    }
  }
  if (deps.getRun().runId !== pending.runId) return "ignored";
  deps.apply(outcomeEvent(pending, outcome, answeredAt - deps.shownAt, answeredAt - decidedAt));
  return outcome.sent ? "sent" : "failed";
}

// Ends the run without a request.
export function deny(
  deps: Pick<ApprovalDeps, "apply" | "getRun" | "now" | "shownAt">,
): ApprovalResult {
  const pending = pendingApproval(deps.getRun());
  if (pending === null) return "ignored";
  deps.apply(approvalResponseEvent(pending, false, deps.now() - deps.shownAt));
  return "denied";
}
