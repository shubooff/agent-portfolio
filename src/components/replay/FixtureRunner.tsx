"use client";

import { useEffect } from "react";
import type { StatePresets } from "@/lib/replay/fixture-states";
import { useApply } from "@/lib/run/store";
import { useSetUi } from "@/lib/ui/store";
import { useSetTraceMeta } from "@/components/shell/trace-meta";

// Brings the page to the state a test asks for in the URL. It does nothing without the presets,
// which the server passes only in a test build. It reads `window.location.search` in an effect
// because `useSearchParams` would keep `/` from being fully prerendered.
export function FixtureRunner(props: { presets: StatePresets | null }): null {
  const { presets } = props;
  const apply = useApply();
  const setUi = useSetUi();
  const setMeta = useSetTraceMeta();

  useEffect(() => {
    if (presets === null) return;
    const controller = new AbortController();
    void import("@/lib/replay/state-run").then(({ startStateRun }) =>
      controller.signal.aborted
        ? undefined
        : startStateRun({
            search: window.location.search,
            presets,
            apply,
            setUi,
            setMeta,
            signal: controller.signal,
          }),
    );
    return () => {
      controller.abort();
    };
  }, [presets, apply, setUi, setMeta]);

  return null;
}
