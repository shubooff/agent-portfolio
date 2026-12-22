import type { CSSProperties, ReactNode, Ref } from "react";
import type { DrawnSegment, TimelineDrawing } from "@/lib/run/timeline";
import type { AgentConfig } from "@/lib/schema";

// The run timeline's markup, without hooks, so the island and `/e2e/states` can both render it.
// Positions are display milliseconds that CSS divides by `--axis`, so nothing is measured and the
// axis can ease while every bar keeps its own time.
//
// A bar carries its words longest first, each with its length in characters (`--n1`, `--n2`,
// `--n3`). CSS shows the first one that fits.

function at(fraction: number): CSSProperties {
  return { "--f": fraction } as CSSProperties;
}

// A bar's start and length in display milliseconds, and the lengths of its words.
function bar(segment: DrawnSegment): CSSProperties {
  const style: Record<string, number> = { "--s": segment.startMs, "--d": segment.spanMs };
  segment.texts.forEach(({ text }, index) => {
    style[`--n${index + 1}`] = text.length;
  });
  return style as CSSProperties;
}

function lanesStyle(axisMs: number, nowMs: number): CSSProperties {
  return { "--axis": axisMs, "--now": nowMs } as CSSProperties;
}

export function TimelineView(props: {
  readonly ui: AgentConfig["ui"]["timeline"];
  readonly view: TimelineDrawing;
  readonly focusable?: boolean;
  readonly lanesRef?: Ref<HTMLElement>;
}): ReactNode {
  const { ui, view } = props;
  return (
    <section className="node run" data-region="timeline" aria-label={ui.title}>
      <div className="run__h">
        <h2 className="type-mono-badge">{ui.title}</h2>
        <span className="run__meta type-mono-badge" data-part="run-meta">
          {view.meta}
        </span>
      </div>
      <figure
        ref={props.lanesRef}
        className="run__lanes"
        data-part="run-lanes"
        // A scroll container must be reachable by keyboard (WCAG 2.1.1), which this rule does not
        // foresee. It is a tab stop only while it scrolls.
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={props.focusable === true ? 0 : undefined}
        aria-label={view.empty ? undefined : view.meta}
        data-open={view.live ? "" : undefined}
        style={lanesStyle(view.axisMs, view.nowMs)}
      >
        {view.empty ? (
          <div className="run__empty">{ui.empty}</div>
        ) : (
          <>
            {view.rows.map((row) => (
              <div className="run__row" key={row.key} data-lane={row.key}>
                <div className="run__l">{row.label}</div>
                <div className="run__t">
                  {row.segments.map((segment) => (
                    <div
                      className="seg"
                      key={segment.key}
                      role="img"
                      data-seg={segment.kind}
                      data-open={segment.open ? "" : undefined}
                      data-error={segment.error ? "" : undefined}
                      title={segment.name}
                      aria-label={segment.name}
                      style={bar(segment)}
                    >
                      {segment.texts.map(({ fit, text }) => (
                        <span className="seg__t" key={fit} data-fit={fit}>
                          {text}
                        </span>
                      ))}
                    </div>
                  ))}
                </div>
              </div>
            ))}
            <div className="run__row" data-lane="events">
              <div className="run__l">{view.eventsLabel}</div>
              <div className="run__t run__t--ev" aria-hidden="true">
                {view.ticks.map((tick) => (
                  <div
                    className={`tick tick--${tick.signal}`}
                    key={tick.seq}
                    data-open={tick.open ? "" : undefined}
                    title={tick.title}
                    style={{ "--s": tick.ms } as CSSProperties}
                  />
                ))}
              </div>
            </div>
            <div className="run__grid" aria-hidden="true" style={at(0.25)} />
            <div className="run__grid" aria-hidden="true" style={at(0.5)} />
            <div className="run__grid" aria-hidden="true" style={at(0.75)} />
            <div className="run__now" aria-hidden="true" />
          </>
        )}
      </figure>
    </section>
  );
}
