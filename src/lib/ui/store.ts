"use client";

import { createContext, createElement, type ReactNode, useContext, useState } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { DraftIntent, DrawerTab } from "@/lib/schema";

// UI state that no run produced: the drawer, the ask box, the boot overlay and the Trace tab's
// view. Run telemetry belongs in the run store, never here.

export type TraceView = "events" | "json";

// A command's request to open the drawer. Each new `n` is one request. Focus moves to the element
// with the id `anchor` inside the panel, or to the tab when it is null.
export type DrawerRequest = {
  readonly n: number;
  readonly tab: DrawerTab;
  readonly anchor: string | null;
};

// A sentence for the page's live region that no run produced. Each new `n` is announced once.
export type Announcement = {
  readonly n: number;
  readonly text: string;
};

// The draft card's form, carried into the next contact run by `Start again`. The intent travels
// with the text because the next draft may have another.
export type ContactCarry = Readonly<Record<"name" | "email" | "message", string>> & {
  readonly intent: DraftIntent;
};

export type UiFields = {
  readonly drawerOpen: boolean;
  readonly tab: DrawerTab;
  readonly askText: string;
  // The typed command matched none, or several. Cleared when the box changes.
  readonly askUnknown: boolean;
  readonly bootSeen: boolean;
  readonly traceView: TraceView;
  // Raised by `requestBoot()`; the boot overlay replays each time it changes.
  readonly bootRequest: number;
  readonly drawerRequest: DrawerRequest | null;
  readonly announcement: Announcement | null;
  // Set by `Start again`, taken by the next draft card that shows a pending approval.
  readonly contactCarry: ContactCarry | null;
};

export type UiStoreState = UiFields & {
  // Sets any subset of the fields in one write, so no component renders half a change.
  readonly set: (fields: Partial<UiFields>) => void;
  readonly requestBoot: () => void;
  readonly requestDrawer: (tab: DrawerTab, anchor: string | null) => void;
  readonly announce: (text: string) => void;
};

export type UiStore = StoreApi<UiStoreState>;

export function initialUi(): UiFields {
  return {
    drawerOpen: false,
    tab: "answer",
    askText: "",
    askUnknown: false,
    bootSeen: false,
    traceView: "events",
    bootRequest: 0,
    drawerRequest: null,
    announcement: null,
    contactCarry: null,
  };
}

export function createUiStore(initial: Partial<UiFields> = {}): UiStore {
  return createStore<UiStoreState>()((setState) => ({
    ...initialUi(),
    ...initial,
    set: (fields) => {
      setState(fields);
    },
    requestBoot: () => {
      setState((state) => ({ bootRequest: state.bootRequest + 1 }));
    },
    requestDrawer: (tab, anchor) => {
      setState((state) => ({
        drawerRequest: { n: (state.drawerRequest?.n ?? 0) + 1, tab, anchor },
      }));
    },
    announce: (text) => {
      setState((state) => ({ announcement: { n: (state.announcement?.n ?? 0) + 1, text } }));
    },
  }));
}

const UiStoreContext = createContext<UiStore | null>(null);

// One store per page, so nothing is shared across navigations.
export function UiStoreProvider(props: { children: ReactNode }): ReactNode {
  const [store] = useState(() => createUiStore());
  return createElement(UiStoreContext.Provider, { value: store }, props.children);
}

function useUiStore(): UiStore {
  const store = useContext(UiStoreContext);
  if (store === null) throw new Error("UI hooks must be used within UiStoreProvider");
  return store;
}

export function useUi<T>(selector: (state: UiFields) => T): T {
  return useStore(useUiStore(), selector);
}

export function useSetUi(): (fields: Partial<UiFields>) => void {
  return useStore(useUiStore(), (state) => state.set);
}

export function useRequestBoot(): () => void {
  return useStore(useUiStore(), (state) => state.requestBoot);
}

export function useRequestDrawer(): (tab: DrawerTab, anchor: string | null) => void {
  return useStore(useUiStore(), (state) => state.requestDrawer);
}

export function useAnnounce(): (text: string) => void {
  return useStore(useUiStore(), (state) => state.announce);
}

// Reads the latest fields inside a handler without subscribing to them.
export function useUiSnapshot(): () => UiFields {
  const store = useUiStore();
  return () => store.getState();
}

// Calls `listener` on each boot request, outside React's render, so a render that joins two
// requests loses neither.
export function useBootRequests(): (listener: () => void) => () => void {
  const store = useUiStore();
  return (listener) =>
    store.subscribe((state, previous) => {
      if (state.bootRequest !== previous.bootRequest) listener();
    });
}

// The same for drawer requests.
export function useDrawerRequests(): (listener: (request: DrawerRequest) => void) => () => void {
  const store = useUiStore();
  return (listener) =>
    store.subscribe((state, previous) => {
      if (state.drawerRequest !== null && state.drawerRequest !== previous.drawerRequest) {
        listener(state.drawerRequest);
      }
    });
}
