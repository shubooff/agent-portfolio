"use client";

import type { Pacing } from "@/lib/replay/pacer";
import {
  createContext,
  createElement,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type {
  AgentEvent,
  ContextCardId,
  ContextCardStatus,
  LoopStepStatus,
  ToolCardStatus,
  ToolName,
} from "@/lib/schema";
import { type AnswerState, type AnswerStore, answerOf, createAnswerStore } from "./answer";
import { type Announcements, type AnnounceWords, runAnnouncements } from "./announce";
import { bySeq, lanes, type Timeline } from "./lanes";
import {
  createRunStore,
  type RunStore,
  type RunStoreOptions,
  type RunStoreState,
} from "./run-store";
import {
  type AnswerPaneView,
  answerPane,
  type CardView,
  contextCard,
  drawerStatusParts,
  type GateCard,
  gateCard,
  loopPhase,
  loopSteps,
  mcpCall,
  meter,
  type RunConfig,
  type RunLabel,
  runStateLabel,
  type StatusPart,
  stepCounter,
  thinkLine,
  toolCard,
  traceCount,
} from "./selectors";
import type { CallState, RunState } from "./state";
import { acceptedSince } from "./wires";

export {
  type AnswerEvent,
  createRunStore,
  type RunStore,
  type RunStoreOptions,
  type RunStoreState,
} from "./run-store";

type RunContext = {
  readonly store: RunStore;
  readonly answers: AnswerStore;
  readonly config: RunConfig;
};

const RunStoreContext = createContext<RunContext | null>(null);

// One store per page, so nothing is shared across navigations.
export function RunStoreProvider(props: {
  config: RunConfig;
  options?: RunStoreOptions;
  children: ReactNode;
}): ReactNode {
  const [stores] = useState(() => {
    const answers = createAnswerStore();
    const onAnswer = props.options?.onAnswer;
    const store = createRunStore({
      onAnswer: (event, run) => {
        answers.getState().add(event, run);
        onAnswer?.(event, run);
      },
    });
    return { store, answers };
  });
  return createElement(
    RunStoreContext.Provider,
    { value: { ...stores, config: props.config } },
    props.children,
  );
}

function useRunContext(): RunContext {
  const context = useContext(RunStoreContext);
  if (context === null) throw new Error("run hooks must be used within RunStoreProvider");
  return context;
}

function useRun<T>(selector: (run: RunState) => T): T {
  return useStore(useRunContext().store, (state) => selector(state.run));
}

function useRunShallow<T extends object>(selector: (run: RunState) => T): T {
  return useStore(
    useRunContext().store,
    useShallow((state: RunStoreState) => selector(state.run)),
  );
}

export function useApply(): (event: AgentEvent) => void {
  return useStore(useRunContext().store, (state) => state.apply);
}

export function useRunStatus(): RunState["status"] {
  return useRun((run) => run.status);
}

// For the REPLAY badge only. Nothing else may depend on whether a run is live.
export function useRunMode(): RunState["mode"] {
  return useRun((run) => run.mode);
}

export function useRunStateLabel(): RunLabel {
  return useRunShallow(runStateLabel);
}

// The ask text is passed in, because the run store never reads the UI store.
export function useGate(askText = "", askUnknown = false): GateCard {
  return useRunShallow((run) => gateCard(run, askText, askUnknown));
}

export function useLoop(): {
  phase: ReturnType<typeof loopPhase>;
  plan: LoopStepStatus;
  call: LoopStepStatus;
  read: LoopStepStatus;
  answer: LoopStepStatus;
} {
  return useRunShallow((run) => ({ phase: loopPhase(run), ...loopSteps(run) }));
}

export function useStepCounter(): string {
  return useRun(stepCounter);
}

function useAnswerState(): AnswerState {
  return useStore(useRunContext().answers, (state) => state.answer);
}

// For hooks that combine the run and the answer. Their selectors run in render, so none of them
// returns a fresh object to the store.
function useRunState(): RunState {
  return useRun((run) => run);
}

export function useThinkLine(idle: string): string {
  return thinkLine(useRunState(), idle, useAnswerState());
}

export function useAnswerPane(): AnswerPaneView {
  return answerPane(useRunState(), useAnswerState());
}

export function useDrawerStatusParts(): readonly StatusPart[] | null {
  return drawerStatusParts(useRunState());
}

export function useTraceCount(): number {
  return traceCount(useRunState(), useAnswerState());
}

// Reads the latest run state inside an event handler without subscribing to it.
export function useRunSnapshot(): () => RunState {
  const { store } = useRunContext();
  return () => store.getState().run;
}

// Calls `listener` synchronously inside `apply` on every change, so transitions arrive in event
// order.
export function useRunTransition(listener: (next: RunState, previous: RunState) => void): void {
  const { store } = useRunContext();
  useEffect(
    () => store.subscribe((next, previous) => listener(next.run, previous.run)),
    [store, listener],
  );
}

// The same for the answer's text and cards.
export function useAnswerTransition(
  listener: (next: AnswerState, previous: AnswerState) => void,
): void {
  const { answers } = useRunContext();
  useEffect(
    () => answers.subscribe((next, previous) => listener(next.answer, previous.answer)),
    [answers, listener],
  );
}

export function useMeter(): string {
  return useRun(meter);
}

export function useContextCard(key: ContextCardId): CardView<ContextCardStatus> {
  const { config } = useRunContext();
  return useRunShallow((run) => contextCard(run, key, config));
}

export function useToolCard(tool: ToolName): CardView<ToolCardStatus> {
  const { config } = useRunContext();
  return useRunShallow((run) => toolCard(run, tool, config));
}

// Selects the events and builds the timeline in render: a selector that built it would return a
// fresh object on every store change. `pacing` is the one the run was played with.
export function useLanes(pacing?: Pacing): Timeline {
  const answer = answerOf(
    useAnswerState(),
    useRun((run) => run.runId),
  );
  return lanes(bySeq(useEvents(), answer.events), pacing);
}

export function useMcpCall(): CallState | null {
  return useRun(mcpCall);
}

export function useEvents(): RunState["events"] {
  return useRun((run) => run.events);
}

export function useDropped(): number {
  return useRun((run) => run.dropped);
}

// Every event of the current run in `seq` order, the answer's included.
export function useTraceEvents(): readonly AgentEvent[] {
  const answer = answerOf(
    useAnswerState(),
    useRun((run) => run.runId),
  );
  return bySeq(useEvents(), answer.events);
}

// The fold runs again only when the events change, because the React Compiler memoises it.
export function useAnnouncements(words: AnnounceWords): Announcements {
  return runAnnouncements(useEvents(), words);
}

// Called synchronously inside `apply` with the newly accepted events, so none is missed when
// several are applied within one render. `restarted` is true for a new run, which passes its whole
// log.
export type TicketListener = (
  accepted: readonly AgentEvent[],
  run: RunState,
  restarted: boolean,
) => void;

export function useTicketEvents(listener: TicketListener): void {
  const { store } = useRunContext();
  useEffect(
    () =>
      store.subscribe((next, previous) => {
        const change = acceptedSince(next.run, previous.run);
        if (change !== null) listener(change.accepted, next.run, change.restarted);
      }),
    [store, listener],
  );
}
