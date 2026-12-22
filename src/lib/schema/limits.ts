// Limits the schemas enforce and the browser also reads. Kept free of Zod so that importing one
// does not bring the validator into the first load.
export const MAX_STEPS = 4;
export const MAX_PROMPT_CHARS = 300;
export const RUN_ID_MAX = 64;
export const ERROR_MESSAGE_MAX = 300;
export const CONTEXT_CARD_IDS = [
  "who",
  "profile",
  "question",
  "rules",
  "tools",
  "format",
  "limits",
] as const;
// `/api/contact` computes its body cap from these three.
export const CONTACT_NAME_MAX = 80;
export const CONTACT_EMAIL_MAX = 160;
export const CONTACT_MESSAGE_MAX = 1200;
