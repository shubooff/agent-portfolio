import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TraceSchema } from "@/lib/schema";
import realConfig from "../sample-site/agent.config";

// The try card quotes a featured question and says what its run does. The recording can change, so
// any count of tools, "parallel" or "second step" on the card is checked against the trace.

const NUMBERS: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

function tryCard(): { readonly title: string; readonly text: string } {
  const card = realConfig.ui.welcome.cards.find((one) => one.kicker === "try");
  if (card === undefined) throw new Error("the welcome pane has no try card");
  return card;
}

function quotedQuery(title: string): string {
  const query = realConfig.featuredQueries.find((one) => title.includes(`“${one.prompt}”`));
  if (query === undefined) throw new Error(`the try card quotes no featured question: ${title}`);
  return query.id;
}

function stepsOf(queryId: string): ReadonlyMap<number, number> {
  const file = path.join(import.meta.dirname, "..", "sample-site", "traces", `${queryId}.json`);
  const trace = TraceSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  const calls = new Map<number, number>();
  for (const event of trace.events) {
    if (event.type === "step-start") calls.set(event.step, calls.get(event.step) ?? 0);
    if (event.type === "tool-call" && event.step !== null) {
      calls.set(event.step, (calls.get(event.step) ?? 0) + 1);
    }
  }
  return calls;
}

describe("the welcome pane's try card", () => {
  it("says nothing about its run that the quoted question's trace contradicts", () => {
    const { title, text } = tryCard();
    const steps = stepsOf(quotedQuery(title));
    const words = text.toLowerCase();
    const first = steps.get(1) ?? 0;

    const counted = /\b(one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:tool|call)/.exec(
      words,
    );
    if (counted?.[1] !== undefined) {
      const said = NUMBERS[counted[1]] ?? Number(counted[1]);
      expect(said, `"${text}" against the trace's first step`).toBe(first);
    }
    if (words.includes("parallel")) {
      expect(first, `"${text}": the first step's calls`).toBeGreaterThan(1);
    }
    if (words.includes("second step")) {
      expect(steps.size, `"${text}": the trace's steps`).toBeGreaterThan(1);
    }
  });
});
