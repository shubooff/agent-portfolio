import type { AgentEvent, LoopStep } from "@/lib/schema";
import { reduce } from "./reducer";
import { drawerStatus, loopPhase, runStateLabel } from "./selectors";
import { initialState, type RunState } from "./state";

// What the page's live region says, as a pure function of the run's events. The texts come from the
// functions that draw the visible labels, so the region and the page cannot disagree.

export type AnnounceWords = {
  // The step names the loop card shows.
  readonly loop: Readonly<Record<LoopStep, string>>;
  readonly approval: string;
};

export type Announcements = {
  // Part of the region's keys, so each text is announced once. Null before any run.
  readonly runId: string | null;
  readonly texts: readonly string[];
};

function entered(next: RunState, previous: RunState, status: RunState["status"]): boolean {
  return next.status === status && previous.status !== status;
}

// What one event says, given the run state before and after it. Most events say nothing.
export function announcement(
  next: RunState,
  previous: RunState,
  event: AgentEvent,
  words: AnnounceWords,
): readonly string[] {
  if (next === previous) return [];
  const said: string[] = [];
  // A refused empty prompt has nothing to read out.
  if (event.type === "run-start") {
    const label = runStateLabel(next).text;
    said.push(event.prompt.trim().length > 0 ? `${label} · ${event.prompt}` : label);
  }
  if (next.gate !== previous.gate && next.gate?.verdict === "refuse") {
    const status = drawerStatus(next);
    if (status !== null) said.push(status);
  }
  const phase = loopPhase(next);
  if (phase !== null && phase !== loopPhase(previous)) said.push(words.loop[phase]);
  if (next.approval?.state === "pending" && previous.approval?.state !== "pending") {
    said.push(words.approval);
  }
  if (entered(next, previous, "finished")) {
    // Once an approval settles, the label says what became of the message (`not sent`, `answered`).
    const settled = previous.status === "awaiting-approval";
    const text = settled ? runStateLabel(next).text : drawerStatus(next);
    if (text !== null) said.push(text);
  }
  if (entered(next, previous, "error")) {
    const status = drawerStatus(next);
    if (status !== null) said.push(status);
  }
  return said;
}

// Never the same text twice in a row: a refused gate's status line is also the finished run's.
export function runAnnouncements(
  events: readonly AgentEvent[],
  words: AnnounceWords,
): Announcements {
  let state = initialState();
  const texts: string[] = [];
  for (const event of events) {
    const next = reduce(state, event);
    for (const text of announcement(next, state, event, words)) {
      if (texts.at(-1) !== text) texts.push(text);
    }
    state = next;
  }
  return { runId: state.runId, texts };
}

export function loopWords(
  loop: readonly { readonly step: LoopStep; readonly name: string }[],
): Readonly<Record<LoopStep, string>> {
  const words: Record<LoopStep, string> = { plan: "", call: "", read: "", answer: "" };
  for (const entry of loop) words[entry.step] = entry.name;
  return words;
}
