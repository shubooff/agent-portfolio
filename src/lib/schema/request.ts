import * as z from "zod";
import {
  CONTACT_EMAIL_MAX,
  CONTACT_MESSAGE_MAX,
  CONTACT_NAME_MAX,
  MAX_PROMPT_CHARS,
} from "./limits";
import { DraftIntentSchema } from "./shared";

// The whole body of POST /api/agent. An empty prompt is allowed here because the input gate refuses
// it, so the run can show why.
export const AgentRequestSchema = z.strictObject({
  prompt: z.string().max(MAX_PROMPT_CHARS),
});

export const AgentRefusalSchema = z.strictObject({
  error: z.enum(["live-off", "bad-json", "bad-request", "resting", "rate-limited"]),
  field: z.string().max(40).optional(),
  message: z.string().min(1).max(200),
});

// The draft as proposed. The visitor has typed nothing yet, so the fields may be empty and the
// address is not validated here. POST /api/contact accepts only ContactRequestSchema.
export const ContactDraftSchema = z.strictObject({
  intent: DraftIntentSchema,
  name: z.string().max(CONTACT_NAME_MAX),
  email: z.string().max(CONTACT_EMAIL_MAX),
  message: z.string().max(CONTACT_MESSAGE_MAX),
});

// Checked on the text as sent, before trimming. The name is one line with no control character
// (line breaks, tabs) and no format character (bidirectional overrides, zero-width characters), so
// it cannot forge a line of the mail or reorder what its recipient reads. The message may hold line
// breaks and tabs but no format characters, which also refuses emoji joined with a zero-width
// joiner.
const NO_CONTROL_OR_FORMAT = /^[^\p{Cc}\p{Cf}]*$/u;
const NO_FORMAT = /^\P{Cf}*$/u;

// The whole body of POST /api/contact. There is no recipient field: the recipient is server
// configuration only, and the strict object refuses a `to`.
export const ContactRequestSchema = z.strictObject({
  name: z.string().regex(NO_CONTROL_OR_FORMAT).trim().min(1).max(CONTACT_NAME_MAX),
  email: z.email().max(CONTACT_EMAIL_MAX),
  message: z.string().regex(NO_FORMAT).trim().min(10).max(CONTACT_MESSAGE_MAX),
  intent: DraftIntentSchema.nullable(),
});

export const ContactResponseSchema = z.strictObject({
  state: z.enum(["sent", "mocked", "refused"]),
  message: z.string().min(1).max(200),
});

export type AgentRefusal = z.infer<typeof AgentRefusalSchema>;
export type ContactDraft = z.infer<typeof ContactDraftSchema>;
export type ContactRequest = z.infer<typeof ContactRequestSchema>;
export type ContactResponse = z.infer<typeof ContactResponseSchema>;
