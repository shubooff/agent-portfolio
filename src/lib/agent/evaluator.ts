import type * as z from "zod";
import {
  AnswerCardSchema,
  toolSchemas,
  type EvalCheck,
  type EvalCheckName,
  type Verdict,
} from "@/lib/schema";
import type { RunLedgerSnapshot } from "./ledger";
import type { Evaluate, EvaluateInput } from "./live-adapter";
import { resultFacts } from "./results";

// Judges a finished run with four checks. It is a pure function over what the run did, with no
// model call, clock or network, so the same run always gives the same verdict. Each `detail` is
// built from counts, finish reasons and content ids, never from the model's prose or a provider's
// text.

export type EvaluatorLimits = { readonly maxSteps: number; readonly maxOutputTokens: number };

export type EvaluatorInput = EvaluateInput & { readonly limits: EvaluatorLimits };

export type EvaluatorResult = { readonly checks: EvalCheck[]; readonly verdict: Verdict };

const DETAIL_MAX = 300;

// A citation as the system prompt asks for it, such as `[project-agent]`. Only content ids match,
// so a markdown link's text, a checkbox (`[x]`) or a bracketed word does not fail an honest answer.
const CITATION = /\[(about|contact|(?:principle|skill|project|role|lab)-[a-z0-9-]+)\](?!\()/g;
const ID_MAX = 64;

/** The content ids the text cites, each once, in order of first appearance. */
export function citedIds(text: string): string[] {
  const ids: string[] = [];
  for (const match of text.matchAll(CITATION)) {
    const id = match[1];
    if (id !== undefined && id.length <= ID_MAX && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * Every content id a tool returned in this run. It uses the same reader that fills the
 * `tool-result` event's `sourceIds`, so a check compares against the ids the interface showed.
 */
export function returnedIds(ledger: RunLedgerSnapshot): Set<string> {
  const ids = new Set<string>();
  for (const entry of ledger) {
    if (!entry.ok) continue;
    for (const id of resultFacts(entry.tool, entry.output)?.sourceIds ?? []) ids.add(id);
  }
  return ids;
}

function cap(detail: string): string {
  return detail.length > DETAIL_MAX ? `${detail.slice(0, DETAIL_MAX - 1)}…` : detail;
}

function count(n: number, one: string, many: string): string {
  return `${String(n)} ${n === 1 ? one : many}`;
}

function check(name: EvalCheckName, pass: boolean, detail: string): EvalCheck {
  return { name, pass, detail: cap(detail) };
}

function where(error: z.ZodError): string {
  const issue = error.issues[0];
  if (issue === undefined || issue.path.length === 0) return "the value itself";
  return issue.path.map((key) => String(key)).join(".");
}

// A card's type says nothing about the value that arrived, so its id is read as unknown: a card
// broken enough to lose its id is still named.
function cardName(card: unknown, index: number): string {
  const id =
    typeof card === "object" && card !== null && "id" in card && typeof card.id === "string"
      ? card.id
      : null;
  return id === null ? `card ${String(index + 1)}` : `card ${id}`;
}

function schemaCheck(input: EvaluatorInput): EvalCheck {
  let outputs = 0;
  let failure: string | null = null;
  for (const entry of input.ledger) {
    if (!entry.ok) continue;
    outputs += 1;
    const parsed = toolSchemas[entry.tool].output.safeParse(entry.output);
    if (!parsed.success && failure === null) {
      failure = `${entry.tool} output ${entry.callId} failed at ${where(parsed.error)}`;
    }
  }
  input.cards.forEach((card, index) => {
    const parsed = AnswerCardSchema.safeParse(card);
    if (!parsed.success && failure === null) {
      failure = `${cardName(card, index)} failed at ${where(parsed.error)}`;
    }
  });
  const counted = `${count(outputs, "output", "outputs")} and ${count(input.cards.length, "card", "cards")}`;
  return failure === null
    ? check("schema", true, `${counted} re-parsed`)
    : check("schema", false, `${counted} checked; ${failure}`);
}

/**
 * How many `draft_contact` calls passed a message the draft did not keep. The tool keeps only the
 * visitor's own words, so a dropped message is one the model wrote for the visitor.
 */
export function droppedMessages(ledger: RunLedgerSnapshot): number {
  let dropped = 0;
  for (const entry of ledger) {
    if (!entry.ok || entry.tool !== "draft_contact") continue;
    const passed = toolSchemas.draft_contact.input.safeParse(entry.input);
    const returned = toolSchemas.draft_contact.output.safeParse(entry.output);
    if (!passed.success || !returned.success) continue;
    if (passed.data.message !== undefined && returned.data.draft.message === "") dropped += 1;
  }
  return dropped;
}

// The text must cite only ids returned in this run, and at least one when any was returned. A draft
// message that was not the visitor's own words fails the check too.
function groundingCheck(input: EvaluatorInput): EvalCheck {
  const cited = citedIds(input.text);
  const returned = returnedIds(input.ledger);
  const unreturned = cited.filter((id) => !returned.has(id));
  const dropped = droppedMessages(input.ledger);
  const drafts =
    dropped === 0
      ? ""
      : dropped === 1
        ? " · a draft message not in the question was dropped"
        : ` · ${String(dropped)} draft messages not in the question were dropped`;

  if (unreturned.length > 0) {
    return check(
      "grounding",
      false,
      `cited ${cited.join(", ")}; not returned: ${unreturned.join(", ")}${drafts}`,
    );
  }
  if (cited.length === 0) {
    return returned.size === 0
      ? check("grounding", dropped === 0, `nothing cited and no tool returned ids${drafts}`)
      : check(
          "grounding",
          false,
          `${count(returned.size, "id", "ids")} returned and none cited${drafts}`,
        );
  }
  return check("grounding", dropped === 0, `cited ${cited.join(", ")}; all returned${drafts}`);
}

// A draft alone passes: a contact run needs no retrieval, so calling it ungrounded would misreport
// it. A call the SDK refused never reached the ledger; the adapter counts it in `refused`.
function toolUseCheck(input: EvaluatorInput): EvalCheck {
  let results = 0;
  let errors = input.refused;
  let draft = false;
  for (const entry of input.ledger) {
    if (!entry.ok) {
      errors += 1;
    } else if (entry.tool === "draft_contact") {
      if (toolSchemas.draft_contact.output.safeParse(entry.output).success) draft = true;
      else errors += 1;
    } else if (resultFacts(entry.tool, entry.output) === null) {
      // The adapter reported this call as a tool-error: its output did not match its schema.
      errors += 1;
    } else {
      results += 1;
    }
  }
  const failed = errors > 0 ? ` · ${count(errors, "tool error", "tool errors")}` : "";
  if (results > 0) {
    const awaiting = draft ? " · a draft awaits a person" : "";
    return check(
      "tool-use",
      true,
      `${count(results, "tool result", "tool results")}${failed}${awaiting}`,
    );
  }
  if (draft) return check("tool-use", true, `a draft awaits a person${failed}`);
  return check("tool-use", false, `0 tool results and no draft${failed}`);
}

// `maxOutputTokens` limits each model step, not the run, so each step is judged by its own count. A
// step that hit the limit was cut off, and a final reason other than `stop` means the model still
// wanted to work. A missing count fails nothing, but the detail says it was missing.
function completionCheck(input: EvaluatorInput): EvalCheck {
  const { maxSteps, maxOutputTokens } = input.limits;
  const counts = input.steps.flatMap((step) =>
    step.outputTokens === null ? [] : [step.outputTokens],
  );
  const missing = input.steps.length - counts.length;
  const largest = counts.length === 0 ? null : Math.max(...counts);

  const cutOff = input.steps.some((step) => step.finishReason === "length");
  const atLimit = largest !== null && largest >= maxOutputTokens;
  const pass = input.final === "stop" && !cutOff && !atLimit;

  const tokens =
    largest === null
      ? "no step reported its output tokens"
      : `largest step ${String(largest)} / ${String(maxOutputTokens)} tokens${
          missing > 0 ? ` · ${count(missing, "count", "counts")} missing` : ""
        }`;
  const steps = `${String(input.steps.length)} / ${String(maxSteps)} steps`;
  return check("completion", pass, `final reason ${input.final} · ${steps} · ${tokens}`);
}

export function verdictOf(checks: readonly EvalCheck[]): Verdict {
  if (checks.some((one) => one.name === "tool-use" && !one.pass)) return "ungrounded";
  return checks.every((one) => one.pass) ? "verified" : "failed";
}

export function evaluate(input: EvaluatorInput): EvaluatorResult {
  const checks = [
    schemaCheck(input),
    groundingCheck(input),
    toolUseCheck(input),
    completionCheck(input),
  ];
  return { checks, verdict: verdictOf(checks) };
}

/** Binds the config's limits, so a check reports the limits the model call had. */
export function createEvaluate(limits: EvaluatorLimits): Evaluate {
  return (input) => evaluate({ ...input, limits });
}
