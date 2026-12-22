import { createStore, type StoreApi } from "zustand/vanilla";
import type { AnswerCard, BlockEvent, TextDeltaEvent } from "@/lib/schema";
import { lastStep, type RunState } from "./state";

// The current run's answer: its text by step, and its cards. Kept apart from the run state, which
// streaming text must never enter. No client directive, because a server-rendered test page uses
// it.

export type AnswerEvent = TextDeltaEvent | BlockEvent;

// `step` is null for text that arrived outside a step, which a well-formed run never sends.
export type StepText = { readonly step: number | null; readonly text: string };

export type LandedCard = { readonly seq: number; readonly card: AnswerCard };

export type AnswerState = {
  readonly runId: string | null;
  readonly texts: readonly StepText[];
  readonly cards: readonly LandedCard[];
  // Every `text-delta` and `block` in arrival order, for the Trace tab.
  readonly events: readonly AnswerEvent[];
};

const NO_TEXT: readonly StepText[] = [];
const NO_CARDS: readonly LandedCard[] = [];
const NO_EVENTS: readonly AnswerEvent[] = [];

export function emptyAnswer(): AnswerState {
  return { runId: null, texts: NO_TEXT, cards: NO_CARDS, events: NO_EVENTS };
}

function openStep(run: RunState): number | null {
  const step = lastStep(run);
  return step === null || step.finishMs !== null ? null : step.step;
}

// An event of another run clears the previous answer.
export function accumulate(state: AnswerState, event: AnswerEvent, run: RunState): AnswerState {
  const base = state.runId === run.runId ? state : { ...emptyAnswer(), runId: run.runId };
  const events = [...base.events, event];
  if (event.type === "block") {
    return { ...base, events, cards: [...base.cards, { seq: event.seq, card: event.block }] };
  }
  const step = openStep(run);
  const texts = [...base.texts];
  const index = texts.findIndex((entry) => entry.step === step);
  if (index === -1) texts.push({ step, text: event.text });
  else texts[index] = { step, text: `${texts[index]?.text ?? ""}${event.text}` };
  return { ...base, events, texts };
}

// Empty while the accumulator still holds another run's answer.
export function answerOf(state: AnswerState, runId: string | null): AnswerState {
  return runId !== null && state.runId === runId ? state : emptyAnswer();
}

export function stepText(state: AnswerState, runId: string | null, step: number | null): string {
  if (step === null) return "";
  return answerOf(state, runId).texts.find((entry) => entry.step === step)?.text ?? "";
}

// The text of the last step that wrote any.
export function answerLine(state: AnswerState, runId: string | null): string {
  return answerOf(state, runId).texts.at(-1)?.text ?? "";
}

// Removes the citations the model writes for the evaluator (`[project-agent]`) when every id in the
// bracket is in `ids`. Any other bracket is the model's own text and stays. The pattern takes the
// space before a marker but never a line break, so paragraphs stay apart.
const MARKER = /[^\S\n]*\[([^[\]]+)\]/g;

export function withoutCitations(text: string, ids: ReadonlySet<string>): string {
  if (ids.size === 0) return text;
  return text.replace(MARKER, (marker, inner: string) =>
    inner.split(/[,;]/).every((id) => ids.has(id.trim())) ? "" : marker,
  );
}

export type AnswerStoreState = {
  readonly answer: AnswerState;
  readonly add: (event: AnswerEvent, run: RunState) => void;
};

export type AnswerStore = StoreApi<AnswerStoreState>;

export function createAnswerStore(): AnswerStore {
  return createStore<AnswerStoreState>()((set, get) => ({
    answer: emptyAnswer(),
    add: (event, run) => {
      set({ answer: accumulate(get().answer, event, run) });
    },
  }));
}
