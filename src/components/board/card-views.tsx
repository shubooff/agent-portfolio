import Link from "next/link";
import type { CSSProperties, ReactNode, Ref } from "react";
import { ErrorIcon } from "@/components/shell/ErrorIcon";
import { Mark } from "@/components/shell/Mark";
import { TypedText } from "./TypedText";
import type { CardView, GateCard } from "@/lib/run/selectors";
import type {
  AgentConfig,
  ContextCard,
  ContextCardStatus,
  LoopStep,
  LoopStepStatus,
  ToolCardStatus,
  ToolConfig,
} from "@/lib/schema";

// The markup of the gate, the agent card, the context cards and the tool cards. These views have no
// hooks, so the islands and `/e2e/states` render the same thing. The look of each status is in
// board.css, keyed on `data-s`, `data-pass` and `data-run`.

// The label and checks only: the gate's injection phrases and topic keywords stay on the server.
export type GateConfig = Pick<AgentConfig["gate"], "label" | "checks">;

type CheckRowStyle = CSSProperties & {
  readonly "--check-count": number;
  readonly "--check-chars": number;
};

type GateStyle = CheckRowStyle & { readonly "--label-chars": number };

type VerdictStyle = CSSProperties & {
  readonly "--verdict-chars": number;
  readonly "--verdict-short-chars": number;
};

// Counts characters, not UTF-16 code units: each one is a monospaced advance.
function chars(text: string): number {
  return [...text].length;
}

// The check labels are monospaced, so board.css can work out the row's width from these counts and
// narrow its gaps when it does not fit.
export function checkRowStyle(checks: GateConfig["checks"]): CheckRowStyle {
  return {
    "--check-count": checks.length,
    "--check-chars": checks.reduce((sum, check) => sum + chars(check.label), 0),
  };
}

export function gateStyle(gate: GateConfig): GateStyle {
  return { ...checkRowStyle(gate.checks), "--label-chars": chars(gate.label) };
}

// The lengths of the whole verdict and of its short form. board.css clips the verdict to the short
// form when there is no room, and the text stays whole.
export function verdictStyle(view: Pick<GateCard, "verdict" | "short">): VerdictStyle {
  return { "--verdict-chars": chars(view.verdict), "--verdict-short-chars": chars(view.short) };
}

export function GateView(props: { readonly gate: GateConfig; readonly view: GateCard }): ReactNode {
  const { gate, view } = props;
  const pass = (name: string): "true" | "false" | undefined => {
    const check = view.checks.find((entry) => entry.name === name);
    return check === undefined ? undefined : check.pass ? "true" : "false";
  };
  return (
    <div
      className="node gate"
      data-region="gate"
      role="group"
      aria-label={gate.label}
      data-s={view.s}
      style={gateStyle(gate)}
    >
      <span className="gate__post" aria-hidden="true" />
      <b className="type-mono-badge">{gate.label}</b>
      <ol className="gate__checks">
        {gate.checks.map((check) => (
          <li key={check.name} data-check={check.name} data-pass={pass(check.name)}>
            {check.label}
            {pass(check.name) === undefined ? null : (
              <span className="sr-only">{pass(check.name) === "true" ? " passed" : " failed"}</span>
            )}
          </li>
        ))}
      </ol>
      <span className="gate__v type-mono-badge" data-part="gate-verdict" style={verdictStyle(view)}>
        {view.s === "refuse" ? <ErrorIcon /> : null}
        {view.verdict}
      </span>
      <span className="gate__post" aria-hidden="true" />
    </div>
  );
}

export type AgentView = {
  readonly steps: Readonly<Record<LoopStep, LoopStepStatus>>;
  readonly round: string;
  readonly think: string;
  // How much of the think line is typed so far. The whole line when absent.
  readonly thinkShown?: string;
  readonly meter: string;
};

export function AgentCardView(props: {
  readonly ui: AgentConfig["ui"]["agent"];
  readonly model: string;
  readonly view: AgentView;
  // Set only while an animated run plays, which is when there is something to skip.
  readonly onSkip?: (() => void) | undefined;
  readonly skipRef?: Ref<HTMLButtonElement>;
}): ReactNode {
  const { ui, view } = props;
  return (
    <section className="node agent" data-region="agent" aria-label={ui.label}>
      <div className="agent__h">
        <Mark className="core" />
        <b className="type-title">{ui.name}</b>
        <span className="agent__model type-mono-badge">{props.model}</span>
        <span className="round type-mono-badge" data-part="round">
          {view.round}
        </span>
        {props.onSkip === undefined ? null : (
          <button
            className="skip type-mono-badge"
            type="button"
            onClick={props.onSkip}
            ref={props.skipRef}
          >
            {ui.skip}
          </button>
        )}
      </div>
      <div className="loop">
        {ui.loop.map((step) => (
          <div
            className="step"
            key={step.step}
            data-step={step.step}
            data-s={view.steps[step.step]}
            aria-current={view.steps[step.step] === "active" ? "step" : undefined}
          >
            <b className="type-mono-badge">{step.name}</b>
            <span className="type-caption">{step.caption}</span>
          </div>
        ))}
      </div>
      <div className="agent__f">
        <span className="think type-think" data-part="think">
          <TypedText text={view.think} shown={view.thinkShown ?? view.think} />
        </span>
        <span className="type-mono-badge" data-part="meter">
          {view.meter}
        </span>
      </div>
    </section>
  );
}

export function ContextCardView(props: {
  readonly card: ContextCard;
  readonly view: CardView<ContextCardStatus>;
}): ReactNode {
  const { card, view } = props;
  return (
    <div className="node cx" data-context={card.id} data-s={view.s}>
      <b className="type-label">{card.title}</b>
      <span className="type-mono-telemetry" data-part="card-line">
        {view.line}
      </span>
    </div>
  );
}

// A status line takes the caption's place. The caption stays in the button's accessible name.
export function ToolCardView(props: {
  readonly tool: ToolConfig;
  readonly mcpTag: string;
  readonly view: CardView<ToolCardStatus>;
  // Absent on a `later` card, a card with no query and the static card of `/e2e/states`.
  readonly onPlay?: (() => void) | undefined;
  // A page to open instead of playing a run.
  readonly section?: string | null;
}): ReactNode {
  const { tool, view, section = null } = props;
  const later = tool.status === "later";
  const kind = later ? " tool--later" : tool.mcp === "never" ? " tool--hitl" : "";
  const card = {
    className: `node tool${kind}`,
    "data-tool": tool.name,
    "data-s": view.s,
    "data-note": view.line === null ? undefined : "",
  };
  const body = (
    <>
      <span className="tool__h">
        <code className="type-mono-tool" translate="no">
          {tool.name}
        </code>
        {tool.mcp === "exposed" ? (
          <span className="mcp-tag type-mono-tag-mcp">{props.mcpTag}</span>
        ) : null}
        <i />
      </span>
      <b className="type-label-tool">{tool.title}</b>
      <span className="tool__line type-caption">{tool.caption}</span>
      {view.line === null ? null : (
        <span className="tool__note type-caption">
          {view.s === "error" ? <ErrorIcon /> : null}
          {view.line}
        </span>
      )}
      <span className="sk" aria-hidden="true">
        <i />
        <i />
      </span>
    </>
  );
  if (section !== null && !later) {
    return (
      <Link {...card} href={section} prefetch={false}>
        {body}
      </Link>
    );
  }
  return (
    <button
      {...card}
      type="button"
      aria-disabled={later ? true : undefined}
      onClick={later ? undefined : props.onPlay}
    >
      {body}
    </button>
  );
}
