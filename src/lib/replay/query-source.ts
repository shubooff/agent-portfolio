import { fixtureSource } from "./fixture-states";
import type { TraceSource } from "./load";

// Where a featured query's recorded run comes from. A test build plays hand-written fixtures for
// some queries, so its assertions do not move when a trace is recorded again.
export type QueryFixtures = Readonly<Record<string, string>>;

export const NO_RECORDING = "no recorded run yet";

/** A recorded trace by query id, from its prerendered route. */
export const recordedSource: TraceSource = async (queryId) => {
  const response = await fetch(`/traces/${encodeURIComponent(queryId)}`);
  if (response.status === 404) throw new Error(NO_RECORDING);
  if (!response.ok) throw new Error(`the trace route answered ${response.status}`);
  return response.json();
};

export function querySource(
  fixtures: QueryFixtures | null,
  recorded: TraceSource = recordedSource,
): TraceSource {
  return async (queryId) => {
    // Own keys only, so a query id that names a property of every object finds nothing.
    const fixture =
      fixtures !== null && Object.prototype.hasOwnProperty.call(fixtures, queryId)
        ? fixtures[queryId]
        : undefined;
    return fixture === undefined ? recorded(queryId) : fixtureSource(fixture);
  };
}
