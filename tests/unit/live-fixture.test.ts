import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseEventLine } from "@/lib/agent/live-source";
import type { AgentEvent } from "@/lib/schema";
import { LiveFixtureSchema } from "./helpers/live-fixture";

// The captured live response that `tests/e2e/live-presentation.spec.ts` plays must be one the page
// would accept, read in order.

const fixture = LiveFixtureSchema.parse(
  JSON.parse(readFileSync(new URL("../fixtures/live/fit-stream.json", import.meta.url), "utf8")),
);

const events: AgentEvent[] = fixture.arrivals.flatMap(({ line }) => {
  const parsed = parseEventLine(line);
  return parsed.ok ? [parsed.event] : [];
});

describe("tests/fixtures/live/fit-stream.json", () => {
  it("is one live run, every line an event, in seq order, read in order", () => {
    expect(events).toHaveLength(fixture.arrivals.length);
    expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index));
    const at = fixture.arrivals.map((arrival) => arrival.at);
    expect(at).toEqual(at.toSorted((a, b) => a - b));
    const first = events[0];
    expect(first?.type === "run-start" && first.mode === "live" && first.queryId === null).toBe(
      true,
    );
    expect(first?.type === "run-start" ? first.prompt : null).toBe(fixture.prompt);
    expect(events.at(-1)?.type).toBe("run-finish");
  });

  it("has its cards land before the model's last step", () => {
    const types = events.map((event) => event.type);
    expect(types.indexOf("block")).toBeGreaterThan(-1);
    expect(types.indexOf("block")).toBeLessThan(types.lastIndexOf("step-start"));
    expect(types.indexOf("block")).toBeLessThan(types.indexOf("text-delta"));
  });
});
