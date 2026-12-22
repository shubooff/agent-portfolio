import { readdirSync, readFileSync } from "node:fs";
import { type AgentEvent, AgentEventSchema, TraceSchema } from "../../../src/lib/schema";

// The real runs: the live run captured from the model (`fit`) and every recorded trace in
// `traces/`.

export function liveFit(): readonly AgentEvent[] {
  const capture = JSON.parse(
    readFileSync(new URL("../../fixtures/live/fit-stream.json", import.meta.url), "utf8"),
  ) as { readonly arrivals: readonly { readonly line: string }[] };
  return capture.arrivals.flatMap(({ line }) => {
    const parsed = AgentEventSchema.safeParse(JSON.parse(line));
    return parsed.success ? [parsed.data] : [];
  });
}

export function traceFiles(): readonly string[] {
  return readdirSync(new URL("../../sample-site/traces/", import.meta.url))
    .filter((file) => file.endsWith(".json"))
    .toSorted();
}

export function realRuns(): readonly (readonly [string, readonly AgentEvent[]])[] {
  return [
    ["fit-stream.json (live)", liveFit()],
    ...traceFiles().map((file) => {
      const trace = TraceSchema.parse(
        JSON.parse(
          readFileSync(new URL(`../../sample-site/traces/${file}`, import.meta.url), "utf8"),
        ),
      );
      return [file, trace.events] as const;
    }),
  ];
}

// The answer channel's events and the run's, as the island gives them to `lanes()`.
export function split(events: readonly AgentEvent[]): {
  readonly run: readonly AgentEvent[];
  readonly answer: readonly AgentEvent[];
} {
  return {
    run: events.filter((event) => event.type !== "text-delta" && event.type !== "block"),
    answer: events.filter((event) => event.type === "text-delta" || event.type === "block"),
  };
}
