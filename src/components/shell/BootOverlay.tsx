"use client";

import { type ReactNode, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { BOOT_FRAME, type BootLine, barScale } from "@/lib/boot";
import { useStopLive } from "@/components/replay/RunPlayer";
import { useRunSnapshot } from "@/lib/run/store";
import { useBootRequests, useSetUi, useUiSnapshot } from "@/lib/ui/store";
import { OFF, createSequence } from "./boot-sequence";
import { Mark } from "./Mark";

// The boot overlay. The server renders it hidden and empty. An inline head script (src/lib/boot.ts)
// sets `data-boot` on <html> before the first paint, and CSS shows the overlay until this island
// takes over.
//
// Phases:
// - `off`: nothing shows.
// - `play`: the lines arrive one by one. Any key, click, tap or scroll skips to the fade. A
//   replay takes no scroll.
// - `fade`: the overlay fades while the board assembles behind it.
// - `hold`: a still frame for tests, with no timer and no animation.
// - `still`: a replay under reduced motion. Every line shows at once and any key or click closes
//   it.

const SKIPS = ["keydown", "wheel", "touchmove"] as const;

export function BootOverlay(props: {
  readonly uri: string;
  readonly lines: readonly BootLine[];
  readonly skipKey: string;
  readonly skipTap: string;
}): ReactNode {
  const { uri, lines, skipKey, skipTap } = props;
  const setUi = useSetUi();
  const getUi = useUiSnapshot();
  const getRun = useRunSnapshot();
  const onRequest = useBootRequests();
  const stopLive = useStopLive();
  const [sequence] = useState(() =>
    createSequence({ lines: lines.length, setUi, getUi, getRun, stopLive }),
  );
  const view = useSyncExternalStore(sequence.subscribe, sequence.view, () => OFF);

  useEffect(() => sequence.mount(), [sequence]);
  useEffect(() => onRequest(sequence.replay), [onRequest, sequence]);

  // Nothing is consumed, so the key or the scroll also does its own work. `wheel` and `touchmove`
  // say that the visitor scrolls, also where the page is too short to move. A layout effect attaches
  // the listeners in the same task as the commit that shows the skip hint, so no key can arrive
  // between the two.
  const listening = view.phase === "play" || view.phase === "still";
  useLayoutEffect(() => {
    if (!listening) return;
    for (const type of SKIPS) document.addEventListener(type, sequence.skip, { passive: true });
    return () => {
      for (const type of SKIPS) document.removeEventListener(type, sequence.skip);
    };
  }, [listening, sequence]);

  const rows =
    view.phase === "hold" ? lines.slice(0, BOOT_FRAME.lines) : lines.slice(0, view.shown);
  const bar =
    view.phase === "hold"
      ? BOOT_FRAME.bar
      : view.phase === "off"
        ? 0
        : barScale(view.shown, lines.length);
  const leader = ` ${".".repeat(60)}`;

  return (
    <div
      className="boot"
      data-region="boot"
      data-phase={view.phase}
      data-done={view.phase === "fade" ? "" : undefined}
      aria-hidden="true"
      hidden={view.phase === "off"}
      onClick={(event) => {
        sequence.skip(event.nativeEvent);
      }}
    >
      <div className="boot__in">
        <div className="boot__id">
          <Mark className="boot__mark" />
          {uri}
        </div>
        <ol>
          {rows.map((line) =>
            line.indent ? (
              <li key={line.label} data-more="">
                <span>{line.label}</span>
                <span className="dots" />
                <span className="r" />
              </li>
            ) : (
              <li key={line.label}>
                <span>› {line.label}</span>
                <span className="dots">{leader}</span>
                <span className="r" data-k={line.signal ?? undefined}>
                  {line.value}
                </span>
              </li>
            ),
          )}
        </ol>
        <div className="boot__bar">
          <i style={{ transform: `scaleX(${bar})` }} />
        </div>
        <div className="boot__skip type-mono-badge">
          <span className="k-hint">{skipKey}</span>
          <span className="t-hint">{skipTap}</span>
        </div>
      </div>
    </div>
  );
}
