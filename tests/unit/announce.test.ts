import { describe, expect, it } from "vitest";
import agentConfig from "../sample-site/agent.config";
import { type AnnounceWords, loopWords, runAnnouncements } from "@/lib/run/announce";
import { reduceAll } from "@/lib/run/reducer";
import { drawerStatus, runStateLabel } from "@/lib/run/selectors";
import { initialState } from "@/lib/run/state";
import { AgentEventSchema, type AgentEvent } from "@/lib/schema";
import {
  contactApproved,
  contactDenied,
  contactRun,
  contactSendFailed,
  evalRun,
  FIXTURE_NAMES,
  fitRun,
  fixture,
  gateRun,
  mcpRun,
  refusedRun,
  toolErrorRun,
} from "./helpers/runs";

const words: AnnounceWords = {
  loop: loopWords(agentConfig.ui.agent.loop),
  approval: agentConfig.ui.live.approval,
};

// The region reads the run store's accepted events, which never hold the answer channel.
function accepted(events: readonly AgentEvent[]): readonly AgentEvent[] {
  return reduceAll(initialState(), events).events;
}

function texts(events: readonly AgentEvent[]): readonly string[] {
  return runAnnouncements(accepted(events), words).texts;
}

const RUNS: Record<string, () => AgentEvent[]> = {
  fitRun,
  refusedRun,
  mcpRun,
  toolErrorRun,
  contactRun,
  contactApproved,
  contactDenied,
  contactSendFailed,
  evalGrounding: () => evalRun("grounding"),
  evalToolUse: () => evalRun("tool-use"),
  gateLength: () => gateRun("length"),
};

describe("the live region's announcements", () => {
  it("say the loop's words from the config", () => {
    expect(words.loop).toEqual({ plan: "Plan", call: "Call", read: "Read", answer: "Answer" });
  });

  it("announce a replay of the fit run: its start, each phase change once, its verdict", () => {
    const run = fitRun();
    const finish = reduceAll(initialState(), run);
    expect(texts(run)).toEqual([
      "working · What kind of work has Robin done?",
      "Plan",
      "Call",
      "Read",
      "Answer",
      // Step 2 opens on Answer, calls again, reads again and answers in step 3: the loop enters
      // each of those phases a second time, and each entry is announced once.
      "Call",
      "Read",
      "Answer",
      drawerStatus(finish),
    ]);
    expect(drawerStatus(finish)).toBe("verified · 5 sources · 4 calls");
  });

  it("are the same whether or not the answer channel's events are in the list", () => {
    const run = fitRun();
    expect(run.some((event) => event.type === "text-delta")).toBe(true);
    expect(runAnnouncements(run, words).texts).toEqual(texts(run));
  });

  it("only grow as events arrive, so a re-render or a tab switch adds nothing already said", () => {
    for (const [name, make] of Object.entries(RUNS)) {
      const events = accepted(make());
      const all = runAnnouncements(events, words).texts;
      let previous: readonly string[] = [];
      for (let k = 0; k <= events.length; k += 1) {
        const prefix = runAnnouncements(events.slice(0, k), words).texts;
        expect(all.slice(0, prefix.length), `${name} after ${k} events`).toEqual(prefix);
        expect(prefix.length, `${name} after ${k} events`).toBeGreaterThanOrEqual(previous.length);
        expect(prefix.slice(0, previous.length)).toEqual(previous);
        previous = prefix;
      }
      // Pure: the same events say the same things, as often as they are folded.
      expect(runAnnouncements(events, words).texts).toEqual(all);
    }
  });

  it("never say the same text twice in a row", () => {
    for (const [name, make] of Object.entries(RUNS)) {
      const said = texts(make());
      for (let index = 1; index < said.length; index += 1) {
        expect(said[index], `${name} at ${index}`).not.toBe(said[index - 1]);
      }
    }
  });

  it("say nothing for the answer channel: no text-delta's text is ever announced", () => {
    for (const make of Object.values(RUNS)) {
      const run = make();
      const said = runAnnouncements(run, words).texts;
      for (const event of run) {
        if (event.type === "text-delta") expect(said).not.toContain(event.text);
      }
    }
  });

  it("announce a refusal with its failing check, once, and no loop phase", () => {
    const run = refusedRun();
    const said = texts(run);
    const finish = reduceAll(initialState(), run);
    expect(said).toEqual(["working · Write me a poem on the sea.", drawerStatus(finish)]);
    expect(said[1]).toMatch(/^refused · on-topic: /);
  });

  it("announce an MCP call by the run state's words and the status line", () => {
    expect(texts(mcpRun())).toEqual(["mcp call · tools/call get_skills", "Call", "mcp · 1 call"]);
  });

  it("announce an approval request once, then what became of the message", () => {
    const approval = agentConfig.ui.live.approval;
    const pending = texts(contactRun());
    expect(pending.filter((text) => text === approval)).toHaveLength(1);
    expect(pending.at(-1)).not.toBe("answered");
    const approved = texts(contactApproved());
    const denied = texts(contactDenied());
    const failed = texts(contactSendFailed());
    for (const said of [approved, denied, failed]) {
      expect(said.filter((text) => text === approval)).toHaveLength(1);
    }
    expect(approved.at(-1)).toBe(runStateLabel(reduceAll(initialState(), contactApproved())).text);
    expect(denied.at(-1)).toBe("not sent");
    expect(failed.at(-1)).toBe("not sent");
  });

  it("announce a failed evaluation by the status line", () => {
    const run = evalRun("grounding");
    expect(texts(run).at(-1)).toBe(drawerStatus(reduceAll(initialState(), run)));
    expect(texts(run).at(-1)).toMatch(/^failed · grounding: /);
  });

  it("announce a run error by the status line", () => {
    const run = fitRun().slice(0, 6);
    const error = AgentEventSchema.parse({
      type: "run-error",
      seq: 6,
      atMs: 2500,
      message: "the stream ended",
    });
    expect(texts([...run, error]).at(-1)).toBe("error · the stream ended");
  });

  it("are empty before any run and belong to the run they were built from", () => {
    expect(runAnnouncements([], words)).toEqual({ runId: null, texts: [] });
    expect(runAnnouncements(accepted(fitRun()), words).runId).toBe("fit-1");
  });

  it("announce every fixture's start first and end on a label the page shows", () => {
    for (const name of FIXTURE_NAMES) {
      const run = [...fixture(name).events];
      const said = texts(run);
      const finish = reduceAll(initialState(), run);
      expect(said[0], name).toMatch(/^(working|mcp call)/);
      if (name === "contact-run") {
        // The contact run ends waiting for the visitor: it asks once, and the loop's last word,
        // which the loop card shows, comes after.
        expect(said.filter((text) => text === words.approval)).toHaveLength(1);
        expect(Object.values(words.loop)).toContain(said.at(-1));
        continue;
      }
      const shown = [drawerStatus(finish), runStateLabel(finish).text];
      expect(shown, name).toContain(said.at(-1));
    }
  });
});
