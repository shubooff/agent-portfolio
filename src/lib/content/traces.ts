import type { Trace } from "@/lib/schema";
import type { Registry } from "@/lib/content/build";

// Markdown the page would show as raw characters, because the answer line renders the model's text
// as plain text. A line break alone is not one: it collapses to a space.
const LINE_MARKS: readonly [RegExp, string][] = [
  [/^[-*+\u2022]\s/, "a line starts as a bullet list item"],
  [/^\d{1,2}[.)]\s/, "a line starts as a numbered list item"],
  [/^#{1,6}\s/, "a line starts as a heading"],
];
const TEXT_MARKS: readonly [RegExp, string][] = [
  [/\*\*\S[^*]*\*\*|__\S[^_]*__/, "it holds bold"],
  [/(?:^|[^*\w])\*[^*\s][^*]*\*(?!\*)/, "it holds italics"],
];

// Names the first Markdown mark in a text, or null for plain text.
export function markdownMark(text: string): string | null {
  for (const line of text.split("\n")) {
    const start = line.trimStart();
    for (const [pattern, words] of LINE_MARKS) if (pattern.test(start)) return words;
  }
  for (const [pattern, words] of TEXT_MARKS) if (pattern.test(text)) return words;
  return null;
}

// What the model wrote in each step, in order.
function stepTexts(trace: Trace): readonly { readonly seq: number; readonly text: string }[] {
  const texts: { seq: number; text: string }[] = [];
  let current: { seq: number; text: string } | null = null;
  for (const event of trace.events) {
    if (event.type === "step-start") current = null;
    if (event.type !== "text-delta") continue;
    if (current === null) {
      current = { seq: event.seq, text: "" };
      texts.push(current);
    }
    current.text += event.text;
  }
  return texts;
}

// The checks TraceSchema cannot make, because src/lib/schema/ must not import the config: the query
// and its tools are configured, the prompt and source match, and every cited id is in the content,
// which catches a recording gone stale after an edit. The text must also be free of Markdown.
export function traceProblems(trace: Trace, registry: Registry): readonly string[] {
  const problems: string[] = [];
  const query = registry.featured.find((candidate) => candidate.id === trace.queryId);
  if (query === undefined) {
    problems.push(`queryId '${trace.queryId}' is not a featured query`);
  } else {
    // A reworded prompt, or a query moved between the web and MCP, makes the recording stale.
    if (trace.prompt !== query.prompt) {
      problems.push(`prompt differs from the featured query's ('${query.prompt}')`);
    }
    const start = trace.events[0];
    if (start?.type === "run-start" && start.source !== query.source) {
      problems.push(`source '${start.source}' is not the featured query's ('${query.source}')`);
    }
  }
  for (const event of trace.events) {
    const at = `event ${event.seq} (${event.type})`;
    if ("tool" in event) {
      const tool = registry.tools.find((candidate) => candidate.name === event.tool);
      if (tool === undefined || tool.status !== "built") {
        problems.push(`${at}: tool '${event.tool}' is not a configured, built tool`);
      }
    }
    const cited =
      event.type === "tool-result"
        ? event.sourceIds
        : event.type === "block"
          ? event.block.sourceIds
          : [];
    for (const id of cited) {
      if (registry.byId(id) === undefined) {
        problems.push(`${at}: sourceIds names '${id}', which is not in the content`);
      }
    }
  }
  for (const { seq, text } of stepTexts(trace)) {
    const mark = markdownMark(text);
    if (mark !== null) {
      problems.push(`the text from event ${seq} (text-delta) is not plain: ${mark}`);
    }
  }
  return problems;
}
