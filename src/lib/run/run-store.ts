import { createStore, type StoreApi } from "zustand/vanilla";
import type { AgentEvent } from "@/lib/schema";
import type { AnswerEvent } from "./answer";
import { reduce } from "./reducer";
import { initialState, type RunState } from "./state";

// No client directive, so a server-rendered test page can use the store. The hooks are in
// `store.ts`.

export type RunStoreState = {
  readonly run: RunState;
  // The only way to change the run state.
  readonly apply: (event: AgentEvent) => void;
};

export type RunStore = StoreApi<RunStoreState>;

export type { AnswerEvent } from "./answer";

export type RunStoreOptions = {
  // Receives the answer's text and cards, which never reach the reducer, with the run state as it
  // stood when they arrived.
  readonly onAnswer?: (event: AnswerEvent, run: RunState) => void;
};

export function createRunStore(options: RunStoreOptions = {}): RunStore {
  return createStore<RunStoreState>()((set, get) => ({
    run: initialState(),
    apply: (event: AgentEvent) => {
      if (event.type === "text-delta" || event.type === "block") {
        options.onAnswer?.(event, get().run);
        return;
      }
      const current = get().run;
      const next = reduce(current, event);
      if (next !== current) set({ run: next });
    },
  }));
}
