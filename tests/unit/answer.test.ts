import { describe, expect, it } from "vitest";
import {
  accumulate,
  type AnswerEvent,
  answerLine,
  answerOf,
  createAnswerStore,
  emptyAnswer,
  stepText,
} from "@/lib/run/answer";
import { createRunStore } from "@/lib/run/run-store";
import { type AgentEvent } from "@/lib/schema";
import { fitRun, indexOf, sequence } from "./helpers/runs";

// The accumulator holds the current run's text by step and its cards with their seq. Another run's
// first text or card clears it.

function isAnswer(event: AgentEvent): event is AnswerEvent {
  return event.type === "text-delta" || event.type === "block";
}

// Plays a run through a real run store whose onAnswer feeds a real accumulator, as the provider does.
function play(events: readonly AgentEvent[]) {
  const answers = createAnswerStore();
  const store = createRunStore({ onAnswer: (event, run) => answers.getState().add(event, run) });
  for (const event of events) store.getState().apply(event);
  return { run: store.getState().run, answer: answers.getState().answer };
}

describe("the answer accumulator", () => {
  it("keys each step's text by the step open when it arrived", () => {
    const { run, answer } = play(fitRun());
    expect(answer.runId).toBe(run.runId);
    const steps = answer.texts.map((entry) => entry.step);
    expect(steps).toEqual([...new Set(steps)]);
    const deltas = fitRun().filter((event) => event.type === "text-delta");
    expect(answer.texts.map((entry) => entry.text).join("")).toBe(
      deltas.map((event) => event.text).join(""),
    );
    expect(answerLine(answer, run.runId)).toBe(answer.texts.at(-1)?.text);
  });

  it("joins the deltas of one step", () => {
    const run = fitRun();
    const at = indexOf(run, "text-delta");
    const first = run[at];
    if (first?.type !== "text-delta") throw new Error("fit-run has a text-delta");
    const split = [...run.slice(0, at), { ...first, text: "Needs " }, { ...first, text: "roles." }];
    const { run: state, answer } = play(split);
    const step = state.steps.at(-1)?.step ?? null;
    expect(stepText(answer, state.runId, step)).toBe("Needs roles.");
  });

  it("keeps the cards in arrival order with their seq", () => {
    const events = fitRun();
    const { answer } = play(events);
    const blocks = events.filter((event) => event.type === "block");
    expect(answer.cards.map((entry) => entry.seq)).toEqual(blocks.map((event) => event.seq));
    expect(answer.cards.map((entry) => entry.card)).toEqual(blocks.map((event) => event.block));
    expect(answer.events).toEqual(events.filter(isAnswer));
  });

  it("clears on another run's first answer event, and reads empty for a run it does not hold", () => {
    const first = play(fitRun());
    const second = fitRun().map((event) =>
      event.type === "run-start" ? { ...event, runId: "fit-2" } : event,
    );
    const answers = createAnswerStore();
    const store = createRunStore({ onAnswer: (event, run) => answers.getState().add(event, run) });
    for (const event of [...fitRun(), ...second.slice(0, indexOf(second, "step-start") + 1)]) {
      store.getState().apply(event);
    }
    // The second run has started and written nothing: readers see nothing of the first.
    const run = store.getState().run;
    expect(run.runId).toBe("fit-2");
    expect(answers.getState().answer.runId).toBe(first.run.runId);
    expect(answerOf(answers.getState().answer, run.runId)).toEqual(emptyAnswer());
    expect(answerLine(answers.getState().answer, run.runId)).toBe("");
    // Its first text-delta clears the first run's answer.
    store.getState().apply(second[indexOf(second, "text-delta")] as AgentEvent);
    const answer = answers.getState().answer;
    expect(answer.runId).toBe("fit-2");
    expect(answer.cards).toEqual([]);
    expect(answer.texts).toHaveLength(1);
  });

  it("keeps text that arrives outside a step under no step", () => {
    const [delta] = sequence([{ atMs: 0, type: "text-delta", text: "stray" }], 3);
    if (delta?.type !== "text-delta") throw new Error("a text-delta");
    const { run } = play(fitRun().slice(0, indexOf(fitRun(), "context-ready") + 1));
    const answer = accumulate(emptyAnswer(), delta, run);
    expect(answer.texts).toEqual([{ step: null, text: "stray" }]);
    expect(stepText(answer, run.runId, null)).toBe("");
  });

  it("never touches run state", () => {
    const events = fitRun();
    const answers = createAnswerStore();
    const store = createRunStore({ onAnswer: (event, run) => answers.getState().add(event, run) });
    for (const event of events.slice(0, indexOf(events, "block"))) store.getState().apply(event);
    const before = store.getState().run;
    store.getState().apply(events[indexOf(events, "block")] as AgentEvent);
    expect(store.getState().run).toBe(before);
    expect(answers.getState().answer.cards).toHaveLength(1);
  });
});
