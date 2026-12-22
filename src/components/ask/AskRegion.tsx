import Link from "next/link";
import type { ReactNode } from "react";
import { registry } from "@/lib/content/registry";
import { AskBox } from "./AskBox";

// Without JavaScript the box shows a note that links to /resume. `method="dialog"` outside a
// <dialog> ends the submission without a request, so Enter neither leaves the page nor drops the
// text.
export function AskRegion(props: { readonly stateRoute: boolean }): ReactNode {
  const { config, featured } = registry;
  const { ask } = config.ui;
  const chips = ask.chips.map((id) => ({
    id,
    label: featured.find((query) => query.id === id)?.chip ?? id,
  }));
  return (
    <section className="ask" data-region="ask" aria-label={ask.region}>
      <AskBox
        maxLength={config.model.maxPromptChars}
        placeholder={ask.placeholder}
        label={ask.label}
        submit={ask.submit}
        asking={ask.asking}
        words={{ liveOff: ask.liveOff, live: ask.live }}
        livePrompts={config.features.livePrompts}
        testSwitch={props.stateRoute}
        chips={chips}
        commands={config.commands}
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
