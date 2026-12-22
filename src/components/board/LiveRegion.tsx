"use client";

import type { ReactNode } from "react";
import type { AnnounceWords } from "@/lib/run/announce";
import { useAnnouncements, useRunTransition } from "@/lib/run/store";
import { useSetUi, useUi } from "@/lib/ui/store";

// The page's one `aria-live` region, visually hidden. It holds one paragraph per announcement of
// the current run, then the UI store's latest notice. Each paragraph is keyed by run and position,
// so it enters the region once and a re-render announces nothing again.
export function LiveRegion(props: { readonly words: AnnounceWords }): ReactNode {
  const { runId, texts } = useAnnouncements(props.words);
  const notice = useUi((state) => state.announcement);
  const setUi = useSetUi();
  useRunTransition((next, previous) => {
    if (next.runId !== null && next.runId !== previous.runId) setUi({ announcement: null });
  });

  return (
    <div className="sr-only" data-part="live-region" aria-live="polite">
      {texts.map((text, index) => (
        // The list only grows, so an announcement's index never changes.
        // oxlint-disable-next-line react/no-array-index-key
        <p key={`${runId ?? "none"}-${index}`}>{text}</p>
      ))}
      {notice === null ? null : <p key={`notice-${notice.n}`}>{notice.text}</p>}
    </div>
  );
}
