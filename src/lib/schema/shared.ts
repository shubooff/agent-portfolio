import * as z from "zod";
import { CONTEXT_CARD_IDS } from "./limits";

// Kebab-case. A content id also starts with its kind, which each kind's own schema checks.
export const IdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9-]*$/);
export const QueryIdSchema = IdSchema;
export const CallIdSchema = z.string().min(1).max(64);
export const ToolNameSchema = z.enum([
  "get_about",
  "get_skills",
  "get_projects",
  "get_roles",
  "get_lab",
  "draft_contact",
]);
// The schemes shown on screen. The addresses themselves are in agent.config.ts only.
export const UriSchema = z.string().regex(/^(agent|eval):\/\/[a-z][a-z0-9-]*$/);
export const StepSchema = z.number().int().min(1).max(4);
// Null means the count was not measured, and the interface then shows an empty cell, never a zero.
export const TokenCountSchema = z.number().int().nonnegative().nullable();
// The values the AI SDK documents; the adapter maps anything else to `other`.
export const FinishReasonSchema = z.enum([
  "stop",
  "length",
  "content-filter",
  "tool-calls",
  "error",
  "other",
]);
export const DraftIntentSchema = z.enum(["role", "project", "question", "other"]);
// Required on every content item, so a release check can refuse to ship sample content.
export const SampleSchema = z.boolean();
export const ContextCardIdSchema = z.enum(CONTEXT_CARD_IDS);
// Here rather than in event.ts because the config names the checks too, and event.ts already
// depends on the config's limits.
export const GateCheckNameSchema = z.enum(["length", "injection", "on-topic", "personal-data"]);

// Stored statuses: only the reducer sets them, from events. A call's status is not its tool card's,
// which is derived from all of the tool's calls. The CSS reads these values from data attributes.
export const RunStatusSchema = z.enum([
  "idle",
  "running",
  "awaiting-approval",
  "finished",
  "error",
]);
export const CallStatusSchema = z.enum([
  "open",
  "done",
  "error",
  "awaiting-approval",
  "sending",
  "denied",
]);
export const ApprovalStatusSchema = z.enum(["pending", "sending", "sent", "failed", "denied"]);

// Derived statuses: selectors compute them from run state, and they are never stored. Only the
// verdict is also carried by an event (`eval-result`).
export const RunLabelStatusSchema = z.enum(["idle", "busy", "done", "error"]);
export const GateStatusSchema = z.enum(["idle", "listen", "active", "pass", "refuse", "quiet"]);
export const ContextCardStatusSchema = z.enum(["idle", "active", "done", "quiet"]);
export const LoopStepSchema = z.enum(["plan", "call", "read", "answer"]);
export const LoopStepStatusSchema = z.enum(["idle", "active", "done"]);
export const ToolCardStatusSchema = z.enum([
  "idle",
  "quiet",
  "active",
  "done",
  "error",
  "awaiting",
  "sending",
  "denied",
  "later",
]);
export const VerdictSchema = z.enum(["verified", "failed", "ungrounded"]);

export type Id = z.infer<typeof IdSchema>;
export type ToolName = z.infer<typeof ToolNameSchema>;
export type Step = z.infer<typeof StepSchema>;
export type FinishReason = z.infer<typeof FinishReasonSchema>;
export type DraftIntent = z.infer<typeof DraftIntentSchema>;
export type Sample = z.infer<typeof SampleSchema>;
export type ContextCardId = z.infer<typeof ContextCardIdSchema>;
export type RunStatus = z.infer<typeof RunStatusSchema>;
export type CallStatus = z.infer<typeof CallStatusSchema>;
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;
export type RunLabelStatus = z.infer<typeof RunLabelStatusSchema>;
export type GateStatus = z.infer<typeof GateStatusSchema>;
export type ContextCardStatus = z.infer<typeof ContextCardStatusSchema>;
export type LoopStep = z.infer<typeof LoopStepSchema>;
export type LoopStepStatus = z.infer<typeof LoopStepStatusSchema>;
export type ToolCardStatus = z.infer<typeof ToolCardStatusSchema>;
export type Verdict = z.infer<typeof VerdictSchema>;
