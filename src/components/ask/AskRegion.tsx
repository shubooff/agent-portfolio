import Link from "next/link";
import type { ReactNode } from "react";
import { playableCommands, playableQueries } from "@/lib/content/playable";
import { registry } from "@/lib/content/registry";
import { AskBox } from "./AskBox";

// Without JavaScript the box shows a note that links to /resume. `method="dialog"` outside a
// <dialog> ends the submission without a request, so Enter neither leaves the page nor drops the
// text.
export function AskRegion(props: { readonly stateRoute: boolean }): ReactNode {
  const { config } = registry;
  const { ask } = config.ui;
  const playable = playableQueries();
  const chips = ask.chips.flatMap((id) =>
    playable.filter((query) => query.id === id).map((query) => ({ id, label: query.chip })),
  );
  const questions = playable
    .filter((query) => query.source === "web")
    .flatMap(({ id, chip, prompt }) => [...new Set([chip, prompt])].map((text) => ({ id, text })));
  return (
    <section className="ask" data-region="ask" aria-label={ask.region}>
      <AskBox
        maxLength={config.model.maxPromptChars}
        placeholder={ask.placeholder}
        placeholderWide={ask.placeholderWide}
        label={ask.label}
        submit={ask.submit}
        asking={ask.asking}
        words={{ liveOff: ask.liveOff, live: ask.live }}
        livePrompts={config.features.livePrompts}
        testSwitch={props.stateRoute}
        chips={chips}
        questions={questions}
        commands={playableCommands()}
        note={
          <noscript>
            <p className="ask__nojs type-caption">
              {ask.noScript}{" "}
              <Link href="/resume" prefetch={false}>
                {ask.noScriptLink}
              </Link>
            </p>
          </noscript>
        }
      />
    </section>
  );
}
