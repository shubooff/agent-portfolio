"use client";

import dynamic from "next/dynamic";
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { tokens } from "@/lib/motion/tokens";
import type { ContactTarget } from "@/lib/contact/endpoint";
import { useSkipRun } from "@/components/replay/RunPlayer";
import { useStageTyping, useTyped } from "@/lib/replay/stage-store";
import { useAnswerPane, useRunStatus } from "@/lib/run/store";
import { CARD_LAND, CARD_LAND_TIMING, landTimes } from "@/lib/ui/land";
import { AnswerPaneBody, type AnswerWords, type ChipView } from "./answer-views";
import type { ContactWords } from "./draft-views";

// Only a contact run shows the draft card, so its form and validation load with the first one.
const DraftCard = dynamic(() => import("./DraftCard").then((module) => module.DraftCard));

// The Answer tab: the server-rendered `welcome` before any run, then the current run's answer. Its
// only own state is which cards have already landed, and when.
export function AnswerPane(props: {
  readonly welcome: ReactNode;
  readonly words: AnswerWords;
  readonly suggestions: readonly ChipView[];
  // Each featured query's follow-up chips, by query id.
  readonly followUps: Readonly<Record<string, readonly ChipView[]>>;
  readonly contact: ContactWords;
  readonly contactTarget: ContactTarget;
  readonly contactEmail: string | null;
}): ReactNode {
  const view = useAnswerPane();
  const typing = useStageTyping();
  const line = view.kind === "answer" ? view.line : "";
  const lineShown = useTyped(line, typing);
  const skip = useSkipRun();
  // Once the run is over, any key, click or tap shows the rest of the text.
  const finishing = useRunStatus() === "finished" && lineShown !== line;
  useEffect(() => {
    if (!finishing) return;
    document.addEventListener("pointerdown", skip);
    document.addEventListener("keydown", skip);
    return () => {
      document.removeEventListener("pointerdown", skip);
      document.removeEventListener("keydown", skip);
    };
  }, [finishing, skip]);
  const cardsRef = useRef<HTMLDivElement>(null);
  const landed = useRef(new WeakSet<Element>());
  // Each card list's mount times, in mount order. A new run renders a new list.
  const mounts = useRef(new WeakMap<Element, number[]>());

  // A card lands once, before the browser first paints it. The Web Animations API is used because a
  // CSS animation would replay whenever its pane is hidden and shown again. The global
  // reduced-motion rule cannot stop a script animation, so that setting is checked here.
  useLayoutEffect(() => {
    const list = cardsRef.current;
    if (list === null) return;
    const fresh = [...list.children].filter(
      (card) => card.matches("article.card") && !landed.current.has(card),
    );
    if (fresh.length === 0) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const time = document.timeline.currentTime;
    const now = typeof time === "number" ? time : performance.now();
    const times = mounts.current.get(list) ?? [];
    mounts.current.set(list, times);
    for (const card of fresh) {
      landed.current.add(card);
      times.push(now);
      if (still) continue;
      const landsAt = landTimes(times, tokens.duration.stagger).at(-1) ?? now;
      // Whole milliseconds, without a float's remainder.
      const delay = Math.max(0, Math.round(landsAt - now));
      card.animate([...CARD_LAND], { ...CARD_LAND_TIMING, delay });
    }
  });

  if (view.kind === "welcome") return props.welcome;
  return (
    <AnswerPaneBody
      view={view}
      words={props.words}
      suggestions={props.suggestions}
      followUps={(queryId) => props.followUps[queryId] ?? []}
      cardsRef={cardsRef}
      lineShown={lineShown}
      draft={{
        kicker: props.contact.kicker,
        render: (draft) => (
          <DraftCard
            view={draft}
            words={props.contact}
            target={props.contactTarget}
            email={props.contactEmail}
          />
        ),
      }}
    />
  );
}
