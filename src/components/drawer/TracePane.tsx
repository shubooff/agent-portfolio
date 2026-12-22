"use client";

import { Fragment, type ReactNode } from "react";
import type { AgentEvent } from "@/lib/schema";
import { useDropped, useEvents, useTraceEvents } from "@/lib/run/store";
import { droppedLine, jsonTokens, traceRow, traceTotals } from "@/lib/run/trace";
import { type TraceView, useSetUi, useUi } from "@/lib/ui/store";

// The Trace tab: every event of the run in order, as a list (the page's accessible run log) or as
// raw JSON, then the totals from `run-finish`. Every value shown is a field of an event.

export type TraceWords = {
  readonly empty: string;
  readonly views: { readonly label: string; readonly events: string; readonly json: string };
  readonly totals: string;
  readonly dropped: string;
};

const VIEWS: readonly TraceView[] = ["events", "json"];

function JsonLine({ event }: { readonly event: AgentEvent }): ReactNode {
  return jsonTokens(event).map((token, index) =>
    token.kind === "p" ? (
      token.text
    ) : (
      // A line's tokens are a fixed sequence for one event, so the index is a stable key.
      // oxlint-disable-next-line react/no-array-index-key
      <span className={token.kind} key={index}>
        {token.text}
      </span>
    ),
  );
}

export function TracePane(props: { readonly words: TraceWords }): ReactNode {
  const { words } = props;
  const events = useTraceEvents();
  const totals = traceTotals(useEvents());
  const dropped = droppedLine(useDropped(), words.dropped);
  const view = useUi((state) => state.traceView);
  const setUi = useSetUi();
  const rows = events.map(traceRow);

  return (
    <>
      <div className="tview" role="group" aria-label={words.views.label}>
        {VIEWS.map((entry) => (
          <button
            className="dtab type-mono-badge"
            type="button"
            key={entry}
            data-tv={entry}
            aria-pressed={view === entry}
            onClick={() => {
              setUi({ traceView: entry });
            }}
          >
            {words.views[entry]}
          </button>
        ))}
      </div>
      <ol className="tlist" data-part="trace-list" hidden={view !== "events"}>
        {rows.map((row) => (
          <li key={row.key} data-type={row.type}>
            <span>{row.t}</span>
            <b>{row.type}</b>
            <p>{row.detail}</p>
          </li>
        ))}
      </ol>
      <pre className="json" data-part="trace-json" hidden={view !== "json" || events.length === 0}>
        {view === "json"
          ? events.map((event, line) => (
              <Fragment key={`${event.seq}-${event.type}`}>
                {line > 0 ? "\n" : null}
                <JsonLine event={event} />
              </Fragment>
            ))
          : null}
      </pre>
      {totals === null ? null : (
        <>
          <h3 className="sr-only">{words.totals}</h3>
          <dl className="totals" data-part="trace-totals">
            {totals.map((total) => (
              <Fragment key={total.name}>
                <dt>{total.name}</dt>
                <dd>{total.value}</dd>
              </Fragment>
            ))}
          </dl>
        </>
      )}
      {dropped === null ? null : (
        <p className="dropped type-mono-telemetry" data-part="trace-dropped">
          {dropped}
        </p>
      )}
      <p className="empty type-rule" hidden={events.length > 0}>
        {words.empty}
      </p>
    </>
  );
}
