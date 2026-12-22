import { tokens } from "@/lib/motion/tokens";
import type { Registry } from "@/lib/content/build";
import type { Release } from "@/lib/release";

// The boot sequence: its lines, its timing and the inline head script that holds the page before
// the first paint. It has no DOM code of its own, so unit tests read the values the page shows.

// The sessionStorage key that says the boot has played in this tab.
export const BOOT_KEY = "ag-boot";

// Set on <html> when a first visit opens without the boot, because the setting is off or the failsafe
// ended it before the island arrived. The island then opens the welcome pane as it mounts.
export const WELCOME_ATTRIBUTE = "data-welcome";

// The performance mark the head script sets as it shows the overlay, so the island can count the
// time the visitor has already waited.
export const BOOT_MARK = "ag-boot-start";

// The part of the page a line is about; its value takes that part's colour. `null` keeps the plain
// text colour.
export type BootSignal = "agent" | "context" | "tool" | "eval";

// One row of the overlay. A continuation row (the tool names under `tools`) is indented and has no
// value.
export type BootLine = {
  readonly label: string;
  readonly value: string;
  readonly indent: boolean;
  readonly signal: BootSignal | null;
};

const SEP = " · ";

// Words a boot line may never contain, because nothing is checked while it plays. They match as
// whole words.
export const CLAIM_WORDS = ["ok", "ready", "armed", "signed", "tagged", "listening"] as const;

export function claims(text: string): readonly string[] {
  const words = text.toLowerCase().split(/[^a-z]+/);
  return CLAIM_WORDS.filter((claim) => words.includes(claim));
}

// Every value is a count or a name known at build time. The release line comes last because it is
// left out while the repository is private, so the other lines keep their timing.
export function bootLines(registry: Registry, release: Release | null): readonly BootLine[] {
  const { config } = registry;
  const words = config.ui.boot;
  const count = (n: number): string => n.toLocaleString("en-US");
  const samples = registry.items.filter((item) => item.sample).length;
  const names = config.tools.map((tool) => tool.name);
  const half = Math.ceil(names.length / 2);
  const row = (label: string, value: string, signal: BootSignal | null): BootLine => ({
    label,
    value,
    indent: false,
    signal,
  });
  // The tool names stay plain: only a value takes a colour.
  const more = (label: string): BootLine => ({ label, value: "", indent: true, signal: null });
  return [
    row(words.identity, config.identity.uri, "agent"),
    // `0 sample` would say nothing, so the count shows only when there is one.
    row(
      words.content,
      samples === 0
        ? `${count(registry.items.length)} ${words.items}`
        : `${count(registry.items.length)} ${words.items}${SEP}${count(samples)} ${words.sample}`,
      "context",
    ),
    row(words.tools, count(names.length), "tool"),
    more(names.slice(0, half).join(SEP)),
    more(names.slice(half).join(SEP)),
    row(words.gate, `${count(config.gate.checks.length)} ${words.checks}`, "eval"),
    row(words.mcp, `${count(registry.mcpTools.length)} ${words.exposed}`, "tool"),
    row(words.model, config.model.id, "agent"),
    row(
      words.limits,
      [
        `${count(config.model.maxPromptChars)} ${words.chars}`,
        `${count(config.model.maxSteps)} ${words.steps}`,
        `${count(config.model.maxOutputTokens)} ${words.tokens}`,
      ].join(SEP),
      "agent",
    ),
    ...(release === null ? [] : [row(words.release, release.version, null)]),
  ];
}

// The still frame the `boot` test state holds. It is a design frame, not a moment of the sequence.
export const BOOT_FRAME = { lines: 6, bar: 0.75 } as const;

// When the nth row appears, in milliseconds from the start.
export function lineAt(index: number): number {
  return tokens.duration["boot-lead"] + index * tokens.duration["boot-line"];
}

// When the overlay starts to fade on its own.
export function holdEndsAt(rows: number): number {
  return lineAt(Math.max(rows - 1, 0)) + tokens.duration["boot-hold"];
}

// How much of a delay is left when the island takes over `late` milliseconds after the overlay
// showed. The whole boot then still takes about a second, and a late island shows the lines that are
// due at once.
export function leftOf(delay: number, late: number): number {
  return Math.max(delay - late, 0);
}

// The scale of the progress bar's fill after `shown` of `rows` rows.
export function barScale(shown: number, rows: number): number {
  return rows === 0 ? 1 : Math.min(shown, rows) / rows;
}

// How long the page takes to assemble once the overlay leaves.
export function assemblyMs(elements: number): number {
  return Math.max(elements - 1, 0) * tokens.duration["assemble-stagger"] + tokens.duration.assemble;
}

// The elements that assemble, in DOM order: the context column's head and seven cards, the ask box,
// the gate, the agent card, the timeline, and the tool column's head and six cards. boot.css sets
// their indexes, so keep this count in step with it.
export const ASSEMBLY_ELEMENTS = 19;

// When the head script lets the page go by itself, in milliseconds.
export const BOOT_FAILSAFE = holdEndsAt(10) + tokens.duration["boot-line"];

// The inline script in the document head. It runs before the first paint and only sets attributes on
// <html>: with `data-boot`, CSS shows the overlay. Without JavaScript it never runs, and the page is
// complete.
//
// - It runs on `/` only, not under reduced motion, and once per tab. A browser that refuses storage
//   plays the boot every time.
// - `bootStates` is null in a build without the test flag. With it, a `?state=` page boots only
//   when its preset says so.
// - The timeout releases the page when the client bundle has not taken over by the end of the
//   sequence, so a bundle that never arrives does not leave the page behind the overlay.
// - With `intro` off no visit starts with the boot. A first one still gets the welcome.
export function bootScript(bootStates: readonly string[] | null, intro: boolean): string {
  const route =
    bootStates === null
      ? ""
      : `var q=new URLSearchParams(location.search).get("state");` +
        `if(q!==null){if(${JSON.stringify(bootStates)}.indexOf(q)>=0)d.setAttribute("data-boot","hold");return}`;
  const start = `(function(){var d=document.documentElement;if(location.pathname!=="/")return;${route}`;
  const welcome = `d.setAttribute(${JSON.stringify(WELCOME_ATTRIBUTE)},"")`;
  const firstVisit =
    start +
    `if(matchMedia("(prefers-reduced-motion: reduce)").matches)return;` +
    `var seen=false;try{seen=sessionStorage.getItem(${JSON.stringify(BOOT_KEY)})==="1"}catch(e){}` +
    `if(seen)return;`;
  if (!intro) return `${firstVisit}${welcome}})()`;
  return (
    firstVisit +
    `d.setAttribute("data-boot","");performance.mark(${JSON.stringify(BOOT_MARK)});` +
    `setTimeout(function(){if(d.getAttribute("data-boot")===""){d.removeAttribute("data-boot");${welcome}}},${BOOT_FAILSAFE})})()`
  );
}
