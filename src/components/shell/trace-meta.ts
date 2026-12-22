"use client";

import { createContext, createElement, type ReactNode, useContext, useState } from "react";
import type { Trace } from "@/lib/schema";

// What the replay badge says about the source of a run. It lives in its own context because a
// recording date is a property of the trace file, not of anything that happened in the run.
export type TraceMeta =
  | { readonly kind: "recorded"; readonly recordedAt: string }
  | { readonly kind: "sample" }
  | { readonly kind: "scripted" }
  | { readonly kind: "fixture"; readonly name: string };

// A fixture names itself, whatever its envelope says. A sample trace never claims a date.
export function traceMetaOf(trace: Trace, fixture: string | null = null): TraceMeta {
  if (fixture !== null) return { kind: "fixture", name: fixture };
  if (trace.sample === true) return { kind: "sample" };
  return { kind: "recorded", recordedAt: trace.recordedAt };
}

type TraceMetaContextValue = {
  readonly meta: TraceMeta | null;
  readonly setMeta: (next: TraceMeta | null) => void;
};

const TraceMetaContext = createContext<TraceMetaContextValue>({
  meta: null,
  setMeta: () => {},
});

export function TraceMetaProvider(props: { children: ReactNode }): ReactNode {
  const [meta, setMeta] = useState<TraceMeta | null>(null);
  return createElement(TraceMetaContext.Provider, { value: { meta, setMeta } }, props.children);
}

export function useTraceMeta(): TraceMeta | null {
  return useContext(TraceMetaContext).meta;
}

export function useSetTraceMeta(): (next: TraceMeta | null) => void {
  return useContext(TraceMetaContext).setMeta;
}

// The badge's words. The mode is a parameter because only ReplayBadge may read it from the run.
export function badgeText(
  word: string,
  mode: "replay" | "live" | null,
  meta: TraceMeta | null,
): string {
  if (mode === "live") return "LIVE";
  if (mode === null || meta === null) return word;
  switch (meta.kind) {
    case "recorded":
      return `${word} · recorded ${meta.recordedAt}`;
    case "sample":
      return `${word} · sample run`;
    case "scripted":
      return `${word} · scripted`;
    case "fixture":
      return `${word} · fixture ${meta.name}`;
  }
}
