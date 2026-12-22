import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { registry } from "../../src/lib/content/registry";
import { markdownMark, traceProblems } from "../../src/lib/content/traces";
import { contactQuery } from "../../src/lib/replay/contact-query";
import { TraceSchema, type AgentEvent, type Trace } from "../../src/lib/schema";
import { mcpTrace, webEvents, webTrace } from "./helpers/schema-fixtures";

// Every file in traces/ must parse and still match the content, so a change that breaks a recorded
// run fails here. The checks also run on the schema suite's valid traces, to show they work.

const DIR = new URL("../sample-site/traces/", import.meta.url);

function files(): readonly string[] {
  if (!existsSync(DIR)) return [];
  return readdirSync(DIR)
    .filter((name) => name.endsWith(".json"))
    .toSorted();
}

describe("traces/", () => {
  for (const name of files()) {
    it(`${name} parses, is named after its query and is current with the registry`, () => {
      const parsed = TraceSchema.safeParse(JSON.parse(readFileSync(new URL(name, DIR), "utf8")));
      expect(parsed.success, parsed.error?.message).toBe(true);
      if (!parsed.success) return;
      expect(`${parsed.data.queryId}.json`).toBe(name);
      expect(traceProblems(parsed.data, registry)).toEqual([]);
    });
  }

  it("holds recordings only: no hand-written sample", () => {
    for (const name of files()) {
      const raw: unknown = JSON.parse(readFileSync(new URL(name, DIR), "utf8"));
      expect(TraceSchema.parse(raw).sample, name).toBeUndefined();
    }
  });

  it("holds only files for featured queries", () => {
    const featured = registry.featured.map((query) => `${query.id}.json`);
    for (const name of files()) expect(featured, name).toContain(name);
  });

  it("holds a file for every featured query but contact's, and none for contact", () => {
    // A featured query without a recording would play `no recorded run yet`. The contact query
    // plays its scripted sequence and is never recorded.
    const contactId = contactQuery(registry.config).id;
    const present = files();
    for (const query of registry.featured) {
      if (query.id === contactId) continue;
      expect(
        present,
        `traces/${query.id}.json: record it with \`pnpm trace:record ${query.id}\``,
      ).toContain(`${query.id}.json`);
    }
    expect(present).not.toContain(`${contactId}.json`);
  });
});

describe("the registry-aware trace checks", () => {
  function withEvents(events: AgentEvent[]): Trace {
    return webTrace(events);
  }

  it("pass the schema suite's web and MCP traces, which cite the real content", () => {
    expect(traceProblems(webTrace(), registry)).toEqual([]);
    expect(traceProblems(mcpTrace(), registry)).toEqual([]);
  });

  it("report a query that is not featured", () => {
    expect(traceProblems({ ...webTrace(), queryId: "no-such-query" }, registry)).toEqual([
      "queryId 'no-such-query' is not a featured query",
    ]);
  });

  it("report a prompt or a source the featured query no longer has", () => {
    const fit = webTrace();
    expect(traceProblems({ ...fit, prompt: "Is he still a fit?" }, registry)).toEqual([
      `prompt differs from the featured query's ('${fit.prompt}')`,
    ]);
    const [start, ...rest] = fit.events;
    if (start?.type !== "run-start") throw new Error("the web trace starts with run-start");
    expect(
      traceProblems({ ...fit, events: [{ ...start, source: "mcp" }, ...rest] }, registry),
    ).toEqual(["source 'mcp' is not the featured query's ('web')"]);
  });

  it("report a source id the content no longer holds, in a result and in a card", () => {
    const events = webEvents().map((event): AgentEvent => {
      if (event.type === "tool-result") return { ...event, sourceIds: ["role-gone"] };
      if (event.type === "block") {
        return { ...event, block: { ...event.block, sourceIds: ["role-gone"] } };
      }
      return event;
    });
    expect(traceProblems(withEvents(events), registry)).toEqual([
      "event 5 (tool-result): sourceIds names 'role-gone', which is not in the content",
      "event 6 (block): sourceIds names 'role-gone', which is not in the content",
    ]);
  });

  // The answer line shows the model's text as it is, so a recording with markdown marks is refused.
  function withText(...texts: string[]): Trace {
    const events = webEvents();
    const at = events.findIndex((event) => event.type === "text-delta");
    const deltas = texts.map((text, i): AgentEvent => ({
      type: "text-delta",
      seq: 9 + i,
      atMs: 600 + i,
      text,
    }));
    const after = events
      .slice(at + 1)
      .map((event) => ({ ...event, seq: event.seq + texts.length - 1 }));
    return withEvents([...events.slice(0, at), ...deltas, ...after]);
  }

  it("report a text that is not plain, by the delta its step's text starts at", () => {
    expect(
      traceProblems(
        withText("His work includes:\n- storefronts ", "[project-storefronts]"),
        registry,
      ),
    ).toEqual([
      "the text from event 9 (text-delta) is not plain: a line starts as a bullet list item",
    ]);
    expect(
      traceProblems(withText("He is **an architect** [role-solutions-architect]."), registry),
    ).toEqual(["the text from event 9 (text-delta) is not plain: it holds bold"]);
  });

  it("pass plain text, a line break included, which the answer line collapses", () => {
    expect(
      traceProblems(
        withText("Yes, he is [role-solutions-architect].\n\nHe ", "also builds."),
        registry,
      ),
    ).toEqual([]);
  });

  it.each([
    ["- a list item", "a line starts as a bullet list item"],
    ["Two:\n* one\n* two", "a line starts as a bullet list item"],
    ["Two:\n  \u2022 one", "a line starts as a bullet list item"],
    ["Steps:\n1. first", "a line starts as a numbered list item"],
    ["Steps:\n2) second", "a line starts as a numbered list item"],
    ["## Work\nHe builds.", "a line starts as a heading"],
    ["He is **expert** in it.", "it holds bold"],
    ["He is __expert__ in it.", "it holds bold"],
    ["He is *still* learning it.", "it holds italics"],
  ])("names the mark in %j", (text, words) => {
    expect(markdownMark(text)).toBe(words);
  });

  it.each([
    "He has worked as an engineer since 2018 [role-full-stack].",
    "In 2018. he started.",
    "Robin \u2014 an architect \u2014 builds agents.",
    "He built a knowledge base - and the agents that act on it.",
    "It uses get_skills and get_about, the C# and .NET stack, and 5 * 3 = 15.",
    "Line one.\nLine two, with a [skill-ai-systems] citation.",
  ])("finds no mark in %j", (text) => {
    expect(markdownMark(text)).toBeNull();
  });

  it("report a tool that is configured but not built", () => {
    // No tool in the config is `later`, so declare one here.
    const unbuilt = {
      ...registry,
      tools: registry.tools.map((tool) =>
        tool.name === "get_lab"
          ? { ...tool, status: "later" as const, mcp: "later" as const, query: null }
          : tool,
      ),
    };
    const events = webEvents().map((event): AgentEvent => {
      if (event.type === "tool-call" || event.type === "tool-result") {
        return { ...event, tool: "get_lab" };
      }
      return event;
    });
    expect(traceProblems(withEvents(events), unbuilt)).toEqual([
      "event 4 (tool-call): tool 'get_lab' is not a configured, built tool",
      "event 5 (tool-result): tool 'get_lab' is not a configured, built tool",
    ]);
  });
});
