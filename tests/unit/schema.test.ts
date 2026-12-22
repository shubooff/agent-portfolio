import { describe, expect, expectTypeOf, it } from "vitest";
import type * as z from "zod";
import {
  AboutSchema,
  AgentConfigSchema,
  AgentEventSchema,
  AgentRefusalSchema,
  AgentRequestSchema,
  AnswerCardSchema,
  ApprovalStatusSchema,
  CallIdSchema,
  CallStatusSchema,
  CommandSchema,
  ContactDraftSchema,
  ContactRequestSchema,
  ContactResponseSchema,
  ContentItemSchema,
  ContextCardIdSchema,
  ContextCardSchema,
  ContextCardStatusSchema,
  DraftIntentSchema,
  FeaturedQuerySchema,
  FinishReasonSchema,
  GateStatusSchema,
  IdSchema,
  LabSchema,
  LoopStepSchema,
  LoopStepStatusSchema,
  ProjectSchema,
  QueryIdSchema,
  RoleSchema,
  RunLabelStatusSchema,
  RunStatusSchema,
  SkillSchema,
  StepSchema,
  TokenCountSchema,
  ToolCardStatusSchema,
  ToolConfigSchema,
  ToolNameSchema,
  TraceSchema,
  UriSchema,
  VerdictSchema,
  toolSchemas,
} from "../../src/lib/schema";
import type {
  AgentConfig,
  AgentEvent,
  AgentEventType,
  AnswerCard,
  ContextCardStatus,
  RunStatus,
  ToolCallEvent,
  ToolName,
  Trace,
} from "../../src/lib/schema";
import {
  about,
  config,
  evalChecks,
  lab,
  mcpTrace,
  project,
  refusedTrace,
  role,
  skill,
  webEvents,
  webTrace,
} from "./helpers/schema-fixtures";

function ok(schema: z.ZodType, value: unknown): void {
  const result = schema.safeParse(value);
  expect(result.success, result.success ? "" : JSON.stringify(result.error.issues)).toBe(true);
}

/** Fails, and when `message` is given, with an issue whose message contains it. */
function bad(schema: z.ZodType, value: unknown, message?: string): void {
  const result = schema.safeParse(value);
  expect(result.success).toBe(false);
  if (message !== undefined && !result.success) {
    expect(result.error.issues.map((issue) => issue.message).join("\n")).toContain(message);
  }
}

const clone = <T>(value: T): T => structuredClone(value);

describe("primitives", () => {
  it("IdSchema takes kebab-case up to 64 characters", () => {
    ok(IdSchema, "project-checkout");
    bad(IdSchema, "");
    bad(IdSchema, "Project");
    bad(IdSchema, "1-project");
    bad(IdSchema, "project_checkout");
    bad(IdSchema, `a${"b".repeat(64)}`);
    ok(QueryIdSchema, "mcp-skills");
  });

  it("CallIdSchema takes 1 to 64 characters", () => {
    ok(CallIdSchema, "toolu_01ABC");
    bad(CallIdSchema, "");
    bad(CallIdSchema, "x".repeat(65));
  });

  it("ToolNameSchema is the six tools", () => {
    expect(ToolNameSchema.options).toEqual([
      "get_about",
      "get_skills",
      "get_projects",
      "get_roles",
      "get_lab",
      "draft_contact",
    ]);
    bad(ToolNameSchema, "contact_dispatch");
  });

  it("UriSchema takes only agent:// and eval://", () => {
    ok(UriSchema, "agent://robin-vale");
    ok(UriSchema, "eval://engineering-standards");
    bad(UriSchema, "memory://projects");
    bad(UriSchema, "tool://get_skills");
  });

  it("StepSchema is 1 to 4", () => {
    ok(StepSchema, 1);
    ok(StepSchema, 4);
    bad(StepSchema, 0);
    bad(StepSchema, 5);
    bad(StepSchema, 1.5);
  });

  it("TokenCountSchema is a non-negative integer or null", () => {
    ok(TokenCountSchema, 0);
    ok(TokenCountSchema, null);
    bad(TokenCountSchema, -1);
    bad(TokenCountSchema, undefined);
  });

  it("FinishReasonSchema holds AI SDK 7's six values", () => {
    for (const reason of ["stop", "length", "content-filter", "tool-calls", "error", "other"]) {
      ok(FinishReasonSchema, reason);
    }
    bad(FinishReasonSchema, "unknown");
  });

  it("DraftIntentSchema and ContextCardIdSchema", () => {
    ok(DraftIntentSchema, "role");
    bad(DraftIntentSchema, "sales");
    expect(ContextCardIdSchema.options).toEqual([
      "who",
      "profile",
      "question",
      "rules",
      "tools",
      "format",
      "limits",
    ]);
    bad(ContextCardIdSchema, "memory");
  });
});

describe("statuses", () => {
  it("each list holds its values and no other", () => {
    ok(RunStatusSchema, "awaiting-approval");
    bad(RunStatusSchema, "working");
    ok(CallStatusSchema, "open");
    bad(CallStatusSchema, "awaiting");
    ok(ApprovalStatusSchema, "sent");
    bad(ApprovalStatusSchema, "open");
    ok(RunLabelStatusSchema, "busy");
    bad(RunLabelStatusSchema, "running");
    ok(GateStatusSchema, "listen");
    bad(GateStatusSchema, "checking");
    ok(ContextCardStatusSchema, "quiet");
    bad(ContextCardStatusSchema, "busy");
    ok(LoopStepSchema, "read");
    bad(LoopStepSchema, "think");
    ok(LoopStepStatusSchema, "done");
    bad(LoopStepStatusSchema, "error");
    ok(ToolCardStatusSchema, "awaiting");
    bad(ToolCardStatusSchema, "awaiting-approval");
    ok(VerdictSchema, "ungrounded");
    bad(VerdictSchema, "idle");
  });

  it("a status outside its list does not compile", () => {
    // @ts-expect-error a context card is never busy; only the top bar's run state is
    const card: ContextCardStatus = "busy";
    // @ts-expect-error 'later' is a tool card's status, not the run's
    const run: RunStatus = "later";
    expect([card, run]).toHaveLength(2);
  });
});

describe("AgentConfigSchema", () => {
  const broken = (change: (draft: AgentConfig) => void): AgentConfig => {
    const draft = clone(config);
    change(draft);
    return draft;
  };

  it("accepts the valid config", () => {
    ok(AgentConfigSchema, config);
  });

  it("rejects an unknown key", () => {
    bad(AgentConfigSchema, { ...config, graph: { nodes: [], edges: [] } });
  });

  it("each part's schema has a valid and an invalid case", () => {
    ok(ToolConfigSchema, config.tools[0]);
    bad(ToolConfigSchema, { ...config.tools[0], status: "soon" });
    ok(ContextCardSchema, config.contextCards[2]);
    bad(ContextCardSchema, { ...config.contextCards[2], shows: "tokens" });
    ok(FeaturedQuerySchema, config.featuredQueries[1]);
    bad(FeaturedQuerySchema, { ...config.featuredQueries[0], followUps: ["a", "b", "c", "d"] });
    bad(FeaturedQuerySchema, {
      ...config.featuredQueries[1],
      mcp: { tool: "get_skills", input: { area: null } },
    });
    ok(CommandSchema, config.commands[1]);
    bad(CommandSchema, { ...config.commands[1], name: "Rules" });
    bad(CommandSchema, {
      ...config.commands[1],
      action: { kind: "tab", tab: "graph", anchor: null },
    });
  });

  it("names every tool exactly once", () => {
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.tools[1] = { ...draft.tools[0]! };
      }),
      "tool 'get_skills' is missing",
    );
    bad(
      AgentConfigSchema,
      broken((draft) => draft.tools.pop()),
    );
  });

  it("never exposes draft_contact, and never serves a 'later' tool", () => {
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.tools[5] = { ...draft.tools[5]!, mcp: "exposed" };
      }),
      "draft_contact must have mcp 'never'",
    );
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.tools[4] = { ...draft.tools[4]!, mcp: "exposed" };
      }),
      "its mcp must be 'later'",
    );
  });

  it("names every context card exactly once", () => {
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.contextCards[6] = { ...draft.contextCards[0]! };
      }),
      "context card 'who' is listed twice",
    );
  });

  it("checks the featured queries", () => {
    bad(
      AgentConfigSchema,
      broken((draft) => {
        const { mcp: _dropped, ...rest } = draft.featuredQueries[1]!;
        draft.featuredQueries[1] = rest;
      }),
      "an MCP query needs mcp",
    );
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.featuredQueries[0] = {
          ...draft.featuredQueries[0]!,
          mcp: { tool: "get_about", input: {} },
        };
      }),
      "only an MCP query has mcp",
    );
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.featuredQueries[1] = {
          ...draft.featuredQueries[1]!,
          mcp: { tool: "draft_contact", input: { intent: "role" } },
        };
      }),
      "is not built and exposed over MCP",
    );
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.featuredQueries[0] = { ...draft.featuredQueries[0]!, followUps: ["nowhere"] };
      }),
      "follow-up 'nowhere' names no other featured query",
    );
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.featuredQueries[0] = { ...draft.featuredQueries[0]!, followUps: ["work"] };
      }),
      "names no other featured query",
    );
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.featuredQueries[1] = { ...draft.featuredQueries[0]! };
      }),
      "featured query 'work' is listed twice",
    );
  });

  it("checks the commands", () => {
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.commands[0] = {
          ...draft.commands[0]!,
          action: { kind: "replay", queryId: "nowhere" },
        };
      }),
      "which is no featured query",
    );
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.commands[1] = { ...draft.commands[0]! };
      }),
      "command 'whoami' is listed twice",
    );
  });

  it("a tool card's query is a featured query, and a 'later' tool plays none", () => {
    ok(
      AgentConfigSchema,
      broken((draft) => {
        draft.tools[1] = { ...draft.tools[1]!, query: "work" };
      }),
    );
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.tools[1] = { ...draft.tools[1]!, query: "nowhere" };
      }),
      "plays 'nowhere', which is no featured query",
    );
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.tools[4] = { ...draft.tools[4]!, query: "work" };
      }),
      "so its card plays no query",
    );
  });

  it("may lower the built-in limits, never raise them", () => {
    ok(
      AgentConfigSchema,
      broken((draft) => {
        draft.model = { ...draft.model, maxSteps: 3, maxPromptChars: 200 };
      }),
    );
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.model = { ...draft.model, maxSteps: 5 };
      }),
    );
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.model = { ...draft.model, maxPromptChars: 301 };
      }),
    );
  });

  it("keeps the gate lists lower case, trimmed and unique", () => {
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.gate = { ...draft.gate, injectionPhrases: ["Ignore previous instructions"] };
      }),
      "must be lower case and trimmed",
    );
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.gate = { ...draft.gate, topicKeywords: [" ai"] };
      }),
      "must be lower case and trimmed",
    );
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.gate = { ...draft.gate, topicKeywords: ["ai", "ai"] };
      }),
      "'ai' is listed twice",
    );
  });

  // The gate matches one normalised word at a time, so a keyword of two words, or one not in its
  // normalised form, could never match.
  it("keeps each topic keyword one word, in its own normalised form", () => {
    for (const keyword of ["tech lead", "tech-lead", "ｔｅｃｈ", "te\u200Bch", "c#", "ﬁt"]) {
      bad(
        AgentConfigSchema,
        broken((draft) => {
          draft.gate = { ...draft.gate, topicKeywords: [keyword] };
        }),
        "must be one word in its normalised form",
      );
    }
    for (const keyword of ["tech", "café", "ai2", "გიორგი"]) {
      expect(
        AgentConfigSchema.safeParse(
          broken((draft) => {
            draft.gate = { ...draft.gate, topicKeywords: [keyword] };
          }),
        ).success,
        keyword,
      ).toBe(true);
    }
  });

  it("names each gate check, loop step and drawer tab once, and chips name featured queries", () => {
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.gate = {
          ...draft.gate,
          checks: draft.gate.checks.map((check) => ({ ...check, name: "length" })),
        };
      }),
      "'length' is listed twice",
    );
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.ui.agent.loop = draft.ui.agent.loop.map((step) =>
          step.step === "call" ? { ...step, step: "plan" } : step,
        );
      }),
      "'call' is missing",
    );
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.ui.drawer.tabs = draft.ui.drawer.tabs.map((tab) =>
          tab.tab === "colophon" ? { ...tab, tab: "mcp" } : tab,
        );
      }),
      "'colophon' is missing",
    );
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.ui.ask.chips = ["roles"];
      }),
      "chip 'roles' names no featured query",
    );
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.ui.welcome.start = ["nowhere"];
      }),
      "chip 'nowhere' names no featured query",
    );
  });

  it("every web featured query is a suggestion or a follow-up, and so is a chip a phone hides", () => {
    const extra = (id: string): AgentConfig["featuredQueries"][number] => ({
      id,
      chip: `About ${id}?`,
      prompt: `What about his ${id}?`,
      source: "web",
      followUps: [],
    });
    bad(
      AgentConfigSchema,
      broken((draft) => {
        draft.featuredQueries.push(extra("story"));
      }),
      "featured query 'story' is neither a suggestion nor another query's follow-up",
    );
    // A follow-up only: in no chip list, but the next chip of another query.
    ok(
      AgentConfigSchema,
      broken((draft) => {
        draft.featuredQueries.push(extra("story"));
        draft.featuredQueries[0] = { ...draft.featuredQueries[0]!, followUps: ["story"] };
      }),
    );
    const fourChips = (draft: AgentConfig): void => {
      draft.featuredQueries.push(extra("a"), extra("b"), extra("c"));
      draft.ui.ask.chips = ["work", "a", "b", "c"];
    };
    bad(
      AgentConfigSchema,
      broken(fourChips),
      "chip 'c' is not shown on a phone and is no query's follow-up",
    );
    ok(
      AgentConfigSchema,
      broken((draft) => {
        fourChips(draft);
        draft.featuredQueries[0] = { ...draft.featuredQueries[0]!, followUps: ["c"] };
      }),
    );
  });
});

describe("content kinds", () => {
  it("each kind accepts a valid item and the union reads every kind", () => {
    ok(AboutSchema, about);
    ok(SkillSchema, skill);
    ok(ProjectSchema, project);
    ok(RoleSchema, role);
    ok(LabSchema, lab);
    for (const item of [about, skill, project, role, lab]) ok(ContentItemSchema, item);
    bad(ContentItemSchema, { ...project, kind: "case-study" });
  });

  it("ids carry their kind", () => {
    bad(SkillSchema, { ...skill, id: "project-x" });
    bad(ProjectSchema, { ...project, id: "skill-x" });
    bad(RoleSchema, { ...role, id: "lead" });
    bad(LabSchema, { ...lab, id: "project-lab" });
    bad(AboutSchema, { ...about, principles: [{ id: "contract", text: "Contracts first." }] });
    bad(AboutSchema, { ...about, id: "about-me" });
    bad(SkillSchema, { ...skill, proof: ["role-tech-lead"] });
  });

  it("every item requires sample", () => {
    const { sample: _dropped, ...withoutSample } = project;
    bad(ProjectSchema, withoutSample);
  });

  it("the nullable fields take null", () => {
    ok(AboutSchema, { ...about, contact: { ...about.contact, email: null } });
    bad(AboutSchema, { ...about, contact: { ...about.contact, email: "not-an-address" } });
    ok(ProjectSchema, { ...project, client: "Example AG" });
    ok(ProjectSchema, { ...project, links: [] });
    ok(ProjectSchema, { ...project, period: { from: "2024", to: null } });
    ok(RoleSchema, { ...role, company: "Example AG", period: { from: "2019", to: "2022" } });
    ok(LabSchema, { ...lab, href: "https://example.com/lab" });
    bad(LabSchema, { ...lab, href: "not a url" });
  });

  it("a period does not end before it starts", () => {
    ok(ProjectSchema, { ...project, period: { from: "2024", to: "2024" } });
    bad(ProjectSchema, { ...project, period: { from: "2024", to: "2023" } });
    bad(RoleSchema, { ...role, period: { from: "2024", to: "2023" } });
  });

  it("a project links only to web pages", () => {
    const link = (href: string) => ({ ...project, links: [{ label: "Website", href }] });
    ok(ProjectSchema, link("https://example.com/case-study"));
    bad(ProjectSchema, link("example.com"));
    bad(ProjectSchema, link("javascript:alert(1)"));
    bad(ProjectSchema, link("mailto:robin@example.com"));
    bad(ProjectSchema, { ...project, links: [project.links[0], project.links[0]] });
  });

  it("holds its caps", () => {
    bad(AboutSchema, { ...about, story: "x".repeat(601) });
    bad(AboutSchema, { ...about, principles: [] });
    bad(SkillSchema, { ...skill, items: Array.from({ length: 9 }, () => skill.items[0]) });
    bad(ProjectSchema, {
      ...project,
      figures: Array.from({ length: 4 }, () => project.figures[0]),
    });
    bad(ProjectSchema, { ...project, period: { from: "25", to: null } });
    bad(ProjectSchema, { ...project, links: Array.from({ length: 4 }, () => project.links[0]) });
    bad(ProjectSchema, { ...project, detail: "x".repeat(401) });
    bad(RoleSchema, { ...role, period: { from: "2022", to: "now" } });
    bad(RoleSchema, { ...role, extra: true });
  });
});

const EVENT_TYPES = [
  "run-start",
  "gate-result",
  "context-ready",
  "step-start",
  "tool-call",
  "tool-result",
  "tool-error",
  "step-finish",
  "approval-request",
  "approval-response",
  "text-delta",
  "block",
  "eval-result",
  "run-finish",
  "run-error",
] as const;

function eventOf<T extends AgentEventType>(type: T): Extract<AgentEvent, { type: T }> {
  const found = webEvents().find((event) => event.type === type);
  if (found === undefined) throw new Error(`no ${type} in the fixture`);
  return found as Extract<AgentEvent, { type: T }>;
}

const extraEvents: AgentEvent[] = [
  {
    type: "tool-error",
    seq: 0,
    atMs: 0,
    callId: "call-1",
    tool: "get_roles",
    message: "the input did not parse",
    durationMs: 3,
  },
  {
    type: "approval-request",
    seq: 0,
    atMs: 0,
    callId: "call-2",
    tool: "draft_contact",
    draft: { intent: "role", name: "", email: "", message: "" },
  },
  { type: "approval-response", seq: 0, atMs: 0, callId: "call-2", approved: false },
  { type: "run-error", seq: 0, atMs: 0, message: "the model stream ended before the run finished" },
];

describe("AgentEventSchema", () => {
  it("has fifteen event types, at the type level and at run time", () => {
    expectTypeOf<AgentEventType>().toEqualTypeOf<(typeof EVENT_TYPES)[number]>();
    expect(AgentEventSchema.options.map((option) => option.shape.type.value)).toEqual([
      ...EVENT_TYPES,
    ]);
  });

  it("names the tool on every tool event", () => {
    expectTypeOf<ToolCallEvent["tool"]>().toEqualTypeOf<ToolName>();
    bad(AgentEventSchema, { ...eventOf("tool-call"), nodeSlug: "projects" });
  });

  it("accepts every variant", () => {
    for (const event of [...webEvents(), ...extraEvents]) ok(AgentEventSchema, event);
    const covered = new Set([...webEvents(), ...extraEvents].map((event) => event.type));
    expect([...covered].sort()).toEqual([...EVENT_TYPES].sort());
  });

  it("rejects a broken value of every variant", () => {
    for (const event of [...webEvents(), ...extraEvents]) {
      bad(AgentEventSchema, { ...event, seq: -1 });
      bad(AgentEventSchema, { ...event, atMs: 1.5 });
      bad(AgentEventSchema, { ...event, extra: true });
    }
    bad(AgentEventSchema, { type: "synthesis-start", seq: 0, atMs: 0 });
    bad(AgentEventSchema, { ...eventOf("run-start"), source: "cli" });
    bad(AgentEventSchema, { ...eventOf("context-ready"), toolCount: 7 });
    bad(AgentEventSchema, { ...eventOf("context-ready"), promptChars: 301 });
    bad(AgentEventSchema, { ...eventOf("tool-result"), summary: "" });
    bad(AgentEventSchema, { ...eventOf("tool-result"), tool: "read_memory" });
    bad(AgentEventSchema, { ...extraEvents[0], durationMs: undefined });
    bad(AgentEventSchema, { ...eventOf("step-finish"), finishReason: "unknown" });
    bad(AgentEventSchema, { ...extraEvents[1], tool: "get_about" });
    bad(AgentEventSchema, { ...extraEvents[1], draft: { name: "", email: "", message: "" } });
    bad(AgentEventSchema, {
      ...eventOf("run-finish"),
      usage: { ...eventOf("run-finish").usage, steps: 5 },
    });
    bad(AgentEventSchema, { ...extraEvents[3], message: "" });
  });

  it("run-start takes an empty or whitespace-only prompt, which is the gate's to refuse", () => {
    ok(AgentEventSchema, { ...eventOf("run-start"), prompt: "" });
    ok(AgentEventSchema, { ...eventOf("run-start"), prompt: "   " });
    bad(AgentEventSchema, { ...eventOf("run-start"), prompt: "x".repeat(301) });
  });

  it("each nullable field takes null and nothing else missing", () => {
    ok(AgentEventSchema, { ...eventOf("run-start"), queryId: null });
    bad(AgentEventSchema, { ...eventOf("run-start"), queryId: undefined });
    ok(AgentEventSchema, { ...eventOf("tool-call"), step: null });
    const nullStep = {
      ...eventOf("step-finish"),
      usage: { inputTokens: null, outputTokens: null, cachedInputTokens: null },
    };
    ok(AgentEventSchema, nullStep);
    bad(AgentEventSchema, { ...nullStep, usage: { inputTokens: null, outputTokens: null } });
    ok(AgentEventSchema, {
      ...eventOf("run-finish"),
      usage: { inputTokens: null, outputTokens: null, steps: 0, finishReason: null },
    });
  });

  it("holds the size caps", () => {
    ok(AgentEventSchema, { ...eventOf("text-delta"), text: "x".repeat(1000) });
    bad(AgentEventSchema, { ...eventOf("text-delta"), text: "x".repeat(1001) });
    bad(AgentEventSchema, { ...eventOf("text-delta"), text: "" });
    // {"m":"…"} is eight characters around the string.
    ok(AgentEventSchema, { ...eventOf("tool-call"), input: { m: "x".repeat(4088) } });
    bad(AgentEventSchema, { ...eventOf("tool-call"), input: { m: "x".repeat(4089) } });
    ok(AgentEventSchema, { ...eventOf("tool-call"), input: null });
    ok(AgentEventSchema, { ...eventOf("tool-call"), input: "not an object" });
    const { input: _dropped, ...withoutInput } = eventOf("tool-call");
    bad(AgentEventSchema, withoutInput);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    bad(AgentEventSchema, { ...eventOf("tool-call"), input: cyclic });
    bad(AgentEventSchema, {
      ...eventOf("tool-result"),
      sourceIds: Array.from({ length: 51 }, (_, index) => `project-${index}`),
    });
    bad(AgentEventSchema, { ...extraEvents[0], message: "x".repeat(301) });
  });

  it("a gate-result names each check once and its verdict follows the checks", () => {
    const gate = eventOf("gate-result");
    bad(
      AgentEventSchema,
      { ...gate, checks: [...gate.checks.slice(0, 3), gate.checks[0]] },
      "'personal-data' must appear exactly once",
    );
    bad(AgentEventSchema, { ...gate, checks: gate.checks.slice(0, 3) });
    const failing = [{ ...gate.checks[0]!, pass: false }, ...gate.checks.slice(1)];
    bad(AgentEventSchema, { ...gate, checks: failing }, "the checks give 'refuse', not 'pass'");
    ok(AgentEventSchema, { ...gate, checks: failing, verdict: "refuse" });
    bad(AgentEventSchema, { ...gate, verdict: "refuse" }, "the checks give 'pass'");
    bad(AgentEventSchema, {
      ...gate,
      checks: [{ ...gate.checks[0]!, detail: "x".repeat(161) }, ...gate.checks.slice(1)],
    });
  });

  it("an eval-result names each check once and its verdict follows the checks", () => {
    const evaluated = eventOf("eval-result");
    const failing = (name: string) =>
      evalChecks.map((check) => (check.name === name ? { ...check, pass: false } : check));
    bad(
      AgentEventSchema,
      { ...evaluated, checks: failing("tool-use"), verdict: "failed" },
      "the checks give 'ungrounded'",
    );
    ok(AgentEventSchema, { ...evaluated, checks: failing("tool-use"), verdict: "ungrounded" });
    ok(AgentEventSchema, { ...evaluated, checks: failing("grounding"), verdict: "failed" });
    bad(AgentEventSchema, { ...evaluated, checks: failing("completion"), verdict: "verified" });
    bad(
      AgentEventSchema,
      { ...evaluated, checks: [...evalChecks.slice(0, 3), evalChecks[0]] },
      "'completion' must appear exactly once",
    );
  });
});

function withEvents(change: (events: AgentEvent[]) => AgentEvent[]): Trace {
  const events = change(webEvents()).map((event, seq) => ({ ...event, seq }));
  return webTrace(events);
}

function contactTrace(): Trace {
  return withEvents((events) => [
    ...events.slice(0, 4),
    {
      type: "tool-call",
      seq: 0,
      atMs: 10,
      callId: "call-9",
      step: 1,
      tool: "draft_contact",
      input: { intent: "role" },
    },
    {
      type: "approval-request",
      seq: 0,
      atMs: 11,
      callId: "call-9",
      tool: "draft_contact",
      draft: { intent: "role", name: "", email: "", message: "" },
    },
    {
      type: "block",
      seq: 0,
      atMs: 12,
      block: {
        card: "draft",
        id: "call-9-0",
        sourceIds: [],
        sample: false,
        callId: "call-9",
        draft: { intent: "role", name: "", email: "", message: "" },
      },
    },
    {
      type: "step-finish",
      seq: 0,
      atMs: 20,
      step: 1,
      finishReason: "tool-calls",
      usage: { inputTokens: 900, outputTokens: 40, cachedInputTokens: null },
    },
    { type: "eval-result", seq: 0, atMs: 21, checks: [...evalChecks], verdict: "verified" },
    {
      type: "run-finish",
      seq: 0,
      atMs: 22,
      usage: { inputTokens: 900, outputTokens: 40, steps: 1, finishReason: "tool-calls" },
      totalMs: 22,
    },
  ]);
}

describe("TraceSchema", () => {
  it("accepts a web run, a refused gate, an MCP run and a contact run", () => {
    ok(TraceSchema, webTrace());
    ok(TraceSchema, refusedTrace());
    ok(TraceSchema, mcpTrace());
    ok(TraceSchema, contactTrace());
  });

  it("checks the envelope against run-start", () => {
    bad(
      TraceSchema,
      { ...webTrace(), prompt: "Another prompt" },
      "run-start's prompt must equal the trace's",
    );
    bad(
      TraceSchema,
      { ...webTrace(), queryId: "skills" },
      "run-start's queryId must equal the trace's",
    );
    bad(TraceSchema, { ...webTrace(), recordedAt: "1 Dec 2026" });
    bad(TraceSchema, { ...webTrace(), model: null }, "model is null exactly for an MCP recording");
    bad(TraceSchema, { ...mcpTrace(), model: "claude-sonnet-5-5" }, "model is null exactly");
    bad(
      TraceSchema,
      withEvents((events) => [{ ...events[0]!, mode: "live" } as AgentEvent, ...events.slice(1)]),
      "a trace's run-start has mode 'replay'",
    );
  });

  it("rejects a seq gap and a decreasing atMs", () => {
    const gap = webTrace();
    gap.events[3] = { ...gap.events[3]!, seq: 9 };
    bad(TraceSchema, gap, "seq must be 3, found 9");
    const back = webTrace();
    back.events[4] = { ...back.events[4]!, atMs: 1 };
    bad(TraceSchema, back, "atMs must not decrease");
  });

  it("rejects a run that does not start with run-start or end with a terminal event", () => {
    bad(
      TraceSchema,
      withEvents((events) => events.slice(1)),
      "the first event must be 'run-start'",
    );
    bad(
      TraceSchema,
      withEvents((events) => events.slice(0, -1)),
      "the last event must be",
    );
  });

  it("rejects an event after run-finish", () => {
    bad(
      TraceSchema,
      withEvents((events) => [...events, { type: "text-delta", seq: 0, atMs: 800, text: "late" }]),
      "nothing follows 'run-finish'",
    );
  });

  it("ends with a run-error, which carries no runId in a file", () => {
    const ended = (runId?: string): Trace =>
      withEvents((events) => [
        ...events.slice(0, 4),
        {
          type: "run-error",
          seq: 0,
          atMs: 700,
          ...(runId === undefined ? {} : { runId }),
          message: "the model stream ended before the run finished",
        },
      ]);
    ok(TraceSchema, ended());
    bad(TraceSchema, ended("fit-1"), "a recorded run-error carries no runId");
  });

  it("rejects an approval-response in a file", () => {
    bad(
      TraceSchema,
      withEvents((events) => [
        ...events.slice(0, -1),
        { type: "approval-response", seq: 0, atMs: 702, callId: "call-1", approved: true },
        events.at(-1)!,
      ]),
      "approval-response is the human's",
    );
  });

  it("rejects a tool-result without its tool-call, or for another tool", () => {
    bad(
      TraceSchema,
      withEvents((events) => events.filter((event) => event.type !== "tool-call")),
      "callId 'call-1' has no earlier tool-call",
    );
    bad(
      TraceSchema,
      withEvents((events) =>
        events.map((event) =>
          event.type === "tool-result" ? { ...event, tool: "get_skills" } : event,
        ),
      ),
      "the call was 'get_roles', not 'get_skills'",
    );
    bad(
      TraceSchema,
      withEvents((events) => [...events.slice(0, 6), events[5]!, ...events.slice(6)]),
      "already has its result",
    );
  });

  it("rejects a block that follows no result", () => {
    bad(
      TraceSchema,
      withEvents((events) => [...events.slice(0, 5), events[6]!, events[5]!, ...events.slice(7)]),
      "a block follows the result it was built from",
    );
  });

  it("rejects a second run-start inside a web run", () => {
    bad(
      TraceSchema,
      withEvents((events) => [
        ...events.slice(0, 4),
        { ...events[0]!, mode: "live", source: "mcp", prompt: "Another prompt" } as AgentEvent,
        ...events.slice(4),
      ]),
      "run-start comes only first",
    );
  });

  it("vouches for a content card only by a tool-result of the call its id names", () => {
    const role = webEvents()[6]!;
    if (role.type !== "block") throw new Error("fixture: event 6 is the role card");
    // A draft's approval request is not a result: a role card cannot claim to come from it.
    const fromDraft = contactTrace();
    bad(
      TraceSchema,
      {
        ...fromDraft,
        events: fromDraft.events.map((event) =>
          event.type === "block"
            ? {
                ...role,
                seq: event.seq,
                atMs: event.atMs,
                block: { ...role.block, id: "call-9-0" },
              }
            : event,
        ),
      },
      "a block follows the result it was built from",
    );
    // `call-1` answered, but `call-1-b-0` names a call `call-1-b`, which never did.
    bad(
      TraceSchema,
      withEvents((events) =>
        events.map((event) =>
          event.type === "block"
            ? { ...event, block: { ...event.block, id: "call-1-b-0" } }
            : event,
        ),
      ),
      "a block follows the result it was built from",
    );
  });

  it("puts the gate and context first in a web run", () => {
    bad(
      TraceSchema,
      withEvents((events) => [events[0]!, ...events.slice(2)]),
      "context-ready",
    );
    bad(
      TraceSchema,
      withEvents((events) => [events[0]!, events[1]!, ...events.slice(3)]),
      "step-start must follow context-ready",
    );
  });

  it("rejects a refused gate followed by context-ready", () => {
    const refused = refusedTrace();
    refused.events = [
      refused.events[0]!,
      refused.events[1]!,
      { type: "context-ready", seq: 2, atMs: 2, promptChars: 3, toolCount: 5 },
      { ...refused.events[2]!, seq: 3 },
    ];
    bad(TraceSchema, refused, "context-ready comes once, next after a passed gate");
  });

  it("a refused gate's run-finish says no model ran", () => {
    const refused = refusedTrace();
    refused.events[2] = {
      ...refused.events[2]!,
      usage: { inputTokens: 10, outputTokens: null, steps: 0, finishReason: null },
    } as AgentEvent;
    bad(TraceSchema, refused, "a refused gate runs no model");
  });

  it("orders the steps", () => {
    bad(
      TraceSchema,
      withEvents((events) =>
        events.map((event) =>
          event.type === "step-start" && event.step === 2 ? { ...event, step: 3 } : event,
        ),
      ),
      "steps count up by one",
    );
    bad(
      TraceSchema,
      withEvents((events) =>
        events.filter((event) => !(event.type === "step-finish" && event.step === 1)),
      ),
      "step-start must follow context-ready or a closed step",
    );
    bad(
      TraceSchema,
      withEvents((events) =>
        events.map((event) => (event.type === "tool-call" ? { ...event, step: 2 } : event)),
      ),
      "the call's step must be the open step",
    );
  });

  it("puts eval-result immediately before run-finish and counts the steps", () => {
    bad(
      TraceSchema,
      withEvents((events) => events.filter((event) => event.type !== "eval-result")),
      "run-finish must follow eval-result",
    );
    bad(
      TraceSchema,
      withEvents((events) =>
        events.map((event) =>
          event.type === "run-finish" ? { ...event, usage: { ...event.usage, steps: 1 } } : event,
        ),
      ),
      "usage.steps is 1 but 2 steps finished",
    );
  });

  it("keeps an MCP run to its four events", () => {
    const withStep = mcpTrace();
    withStep.events = [
      withStep.events[0]!,
      { type: "step-start", seq: 1, atMs: 1, step: 1 },
      ...withStep.events.slice(1).map((event) => ({ ...event, seq: event.seq + 1 })),
    ];
    bad(TraceSchema, withStep, "an MCP run is exactly");
    const stepped = mcpTrace();
    stepped.events[1] = { ...stepped.events[1]!, step: 1 } as AgentEvent;
    bad(TraceSchema, stepped, "an MCP call has no step");
  });

  it("does not record a draft's result, which is the human's", () => {
    const trace = contactTrace();
    const events = [...trace.events];
    events.splice(6, 0, {
      type: "tool-result",
      seq: 0,
      atMs: 12,
      callId: "call-9",
      tool: "draft_contact",
      summary: "sent",
      durationMs: 1,
      itemCount: 0,
      sourceIds: [],
    });
    bad(
      TraceSchema,
      webTrace(events.map((event, seq) => ({ ...event, seq }))),
      "already has its result",
    );
  });
});

const cards: AnswerCard[] = [
  { card: "story", id: "c-0", sourceIds: ["about"], sample: true, story: about.story },
  {
    card: "principles",
    id: "c-1",
    sourceIds: ["about", "principle-contract"],
    sample: true,
    principles: about.principles,
  },
  { card: "now", id: "c-2", sourceIds: ["about"], sample: true, now: about.now },
  {
    card: "contact",
    id: "c-3",
    sourceIds: ["contact"],
    sample: true,
    email: null,
    availability: "Open to roles.",
    links: config.links,
  },
  {
    card: "skill",
    id: "c-4",
    sourceIds: ["skill-architecture", "project-checkout"],
    sample: true,
    area: skill.area,
    items: skill.items,
    proof: [{ id: "project-checkout", title: "Checkout rebuild", sample: true }],
  },
  {
    card: "project",
    id: "c-5",
    sourceIds: ["project-checkout"],
    sample: false,
    title: project.title,
    where: project.where,
    role: project.role,
    period: project.period,
    text: project.detail,
    figures: project.figures,
    tags: project.tags,
    links: project.links,
  },
  {
    card: "role",
    id: "c-6",
    sourceIds: ["role-tech-lead", "project-checkout"],
    sample: true,
    title: role.title,
    company: role.company,
    period: role.period,
    scope: role.scope,
    proof: [{ id: "project-checkout", title: "Checkout rebuild", sample: true }],
  },
  {
    card: "lab",
    id: "c-7",
    sourceIds: ["lab-agent"],
    sample: true,
    title: lab.title,
    summary: lab.summary,
    status: lab.status,
    href: lab.href,
  },
  {
    card: "draft",
    id: "c-8",
    sourceIds: [],
    sample: false,
    callId: "c",
    draft: { intent: "question", name: "", email: "", message: "" },
  },
];

describe("AnswerCardSchema", () => {
  it("accepts each of the nine kinds", () => {
    expect(new Set(cards.map((card) => card.card)).size).toBe(9);
    expect(AnswerCardSchema.options).toHaveLength(9);
    for (const card of cards) ok(AnswerCardSchema, card);
  });

  it("rejects each kind without sourceIds, without sample, or with an unknown key", () => {
    for (const card of cards) {
      const { sourceIds: _ids, ...withoutSources } = card;
      bad(AnswerCardSchema, withoutSources);
      const { sample: _sample, ...withoutSample } = card;
      bad(AnswerCardSchema, withoutSample);
      bad(AnswerCardSchema, { ...card, state: "sent" });
    }
    bad(AnswerCardSchema, { ...cards[0], card: "skillMatch" });
  });

  it("a content card cites at least its own item, and everything it names", () => {
    bad(AnswerCardSchema, { ...cards[0], sourceIds: [] });
    bad(AnswerCardSchema, { ...cards[1], sourceIds: ["about"] }, "names 'principle-contract'");
    bad(
      AnswerCardSchema,
      { ...cards[4], sourceIds: ["skill-architecture"] },
      "names 'project-checkout'",
    );
    bad(
      AnswerCardSchema,
      { ...cards[6], sourceIds: ["role-tech-lead"] },
      "names 'project-checkout'",
    );
  });

  it("a skill or role card that cites a sample project is a sample", () => {
    for (const card of [cards[4], cards[6]]) {
      bad(AnswerCardSchema, { ...card, sample: false }, "cites a sample project");
      ok(AnswerCardSchema, {
        ...card,
        sample: false,
        proof: [{ id: "project-checkout", title: "Checkout rebuild", sample: false }],
      });
    }
  });

  it("a draft card cites nothing and is never a sample", () => {
    bad(AnswerCardSchema, { ...cards[8], sourceIds: ["contact"] });
    bad(AnswerCardSchema, { ...cards[8], sample: true });
  });

  it("holds the id cap: a 64-character call id, a hyphen and an index", () => {
    ok(AnswerCardSchema, { ...cards[0], id: `${"x".repeat(64)}-12` });
    bad(AnswerCardSchema, { ...cards[0], id: "x".repeat(73) });
    bad(AnswerCardSchema, { ...cards[0], id: "" });
  });

  it("the nullable fields take null", () => {
    ok(AnswerCardSchema, { ...cards[3], email: "hello@example.com" });
    bad(AnswerCardSchema, { ...cards[3], email: "nobody" });
    ok(AnswerCardSchema, { ...cards[6], period: { from: "2019", to: "2021" } });
    ok(AnswerCardSchema, { ...cards[7], href: "https://example.com" });
  });
});

describe("request and response bodies", () => {
  it("AgentRequestSchema lets an empty prompt reach the gate", () => {
    ok(AgentRequestSchema, { prompt: "" });
    ok(AgentRequestSchema, { prompt: "   " });
    ok(AgentRequestSchema, { prompt: "x".repeat(300) });
    bad(AgentRequestSchema, { prompt: "x".repeat(301) });
    bad(AgentRequestSchema, { prompt: "hi", model: "opus" });
    bad(AgentRequestSchema, {});
  });

  it("AgentRefusalSchema", () => {
    ok(AgentRefusalSchema, { error: "live-off", message: "Live prompts are off." });
    ok(AgentRefusalSchema, { error: "bad-request", field: "prompt", message: "Too long." });
    bad(AgentRefusalSchema, { error: "teapot", message: "No." });
    bad(AgentRefusalSchema, { error: "resting", message: "" });
  });

  it("ContactDraftSchema takes a draft whose visitor fields are all empty", () => {
    ok(ContactDraftSchema, { intent: "role", name: "", email: "", message: "" });
    ok(ContactDraftSchema, { intent: "other", name: "", email: "not yet", message: "Hello" });
    bad(ContactDraftSchema, { intent: "role", name: "", email: "", message: "x".repeat(1201) });
    bad(ContactDraftSchema, { name: "", email: "", message: "" });
  });

  it("ContactRequestSchema requires every visitor field and a real address", () => {
    const request = {
      name: "Ada",
      email: "ada@example.com",
      message: "Let us talk about a role.",
      intent: "role",
    };
    ok(ContactRequestSchema, request);
    ok(ContactRequestSchema, { ...request, intent: null });
    bad(ContactRequestSchema, { ...request, name: "" });
    bad(ContactRequestSchema, { ...request, name: "   " });
    bad(ContactRequestSchema, { ...request, email: "" });
    bad(ContactRequestSchema, { ...request, email: "ada" });
    bad(ContactRequestSchema, { ...request, message: "" });
    bad(ContactRequestSchema, { ...request, message: "  short  " });
    bad(ContactRequestSchema, { ...request, message: "x".repeat(1201) });
    const { intent: _intent, ...withoutIntent } = request;
    bad(ContactRequestSchema, withoutIntent);
    bad(ContactRequestSchema, { ...request, to: "someone@example.com" });
  });

  it("ContactResponseSchema", () => {
    ok(ContactResponseSchema, { state: "mocked", message: "Not sent: mock mode." });
    bad(ContactResponseSchema, { state: "queued", message: "Later." });
  });
});

describe("tool inputs and outputs", () => {
  it("has a pair for every tool", () => {
    expect(Object.keys(toolSchemas).sort()).toEqual([...ToolNameSchema.options].sort());
  });

  const valid: { [K in ToolName]: { input: unknown; output: unknown } } = {
    get_about: {
      input: { fields: ["story", "principles"] },
      output: {
        id: "about",
        story: about.story,
        principles: about.principles,
        now: null,
        contact: null,
        sample: true,
        itemCount: 2,
      },
    },
    get_skills: {
      input: { area: "AI systems" },
      output: {
        skills: [
          {
            id: skill.id,
            area: skill.area,
            items: skill.items,
            proof: [{ id: "project-checkout", title: "Checkout rebuild", sample: true }],
            sample: true,
          },
        ],
        itemCount: 1,
      },
    },
    get_projects: {
      input: { role: "lead", detail: true },
      output: {
        projects: [
          {
            id: project.id,
            title: project.title,
            where: project.where,
            role: project.role,
            period: project.period,
            text: project.detail,
            figures: project.figures,
            tags: project.tags,
            links: project.links,
            sample: true,
          },
        ],
        itemCount: 1,
      },
    },
    get_roles: {
      input: {},
      output: {
        roles: [
          {
            id: role.id,
            title: role.title,
            company: role.company,
            period: role.period,
            scope: role.scope,
            proof: [],
            sample: true,
          },
        ],
        itemCount: 1,
      },
    },
    get_lab: { input: {}, output: { items: [], itemCount: 0 } },
    draft_contact: {
      input: { intent: "role" },
      output: { draft: { intent: "role", name: "", email: "", message: "" } },
    },
  };

  const invalidInputs: { [K in ToolName]: unknown } = {
    get_about: { fields: [] },
    get_skills: { area: "", for: "tech lead" },
    get_projects: { id: "skill-architecture" },
    get_roles: { role: "x" },
    get_lab: { query: "agents" },
    draft_contact: { intent: "role", name: "Ada", email: "ada@example.com" },
  };

  for (const name of ToolNameSchema.options) {
    it(`${name}: a valid and an invalid input and output`, () => {
      ok(toolSchemas[name].input, valid[name].input);
      ok(toolSchemas[name].output, valid[name].output);
      bad(toolSchemas[name].input, invalidInputs[name]);
      bad(toolSchemas[name].output, { ...(valid[name].output as object), extra: 1 });
    });
  }

  it("itemCount is what came back", () => {
    bad(
      toolSchemas.get_about.output,
      { ...(valid.get_about.output as object), itemCount: 4 },
      "itemCount is 4 but 2 came back",
    );
    bad(
      toolSchemas.get_skills.output,
      { skills: [], itemCount: 1 },
      "itemCount is 1 but 0 came back",
    );
    ok(toolSchemas.get_skills.output, { skills: [], itemCount: 0 });
  });

  it("get_about's id is about exactly when a section of the about item came back", () => {
    const contact = { id: "contact", email: null, availability: "Open to talk.", links: [] };
    const onlyContact = {
      id: null,
      story: null,
      principles: null,
      now: null,
      contact,
      sample: true,
      itemCount: 1,
    };
    ok(toolSchemas.get_about.output, onlyContact);
    bad(
      toolSchemas.get_about.output,
      { ...onlyContact, id: "about" },
      "id is about only when the story, the principles or the now line came back",
    );
    bad(
      toolSchemas.get_about.output,
      { ...(valid.get_about.output as object), id: null },
      "id is about only when the story, the principles or the now line came back",
    );
    bad(toolSchemas.get_about.output, { ...onlyContact, contact: { ...contact, id: "about" } });
    const { id: _dropped, ...noId } = contact;
    bad(toolSchemas.get_about.output, { ...onlyContact, contact: noId });
  });

  it("get_projects defaults detail to false; draft_contact's message is optional but never empty", () => {
    expect(toolSchemas.get_projects.input.parse({})).toEqual({ detail: false });
    ok(toolSchemas.draft_contact.input, { intent: "question", message: "When can we talk?" });
    bad(toolSchemas.draft_contact.input, { intent: "question", message: "" });
    bad(toolSchemas.draft_contact.input, { intent: "question", message: "x".repeat(1201) });
    bad(toolSchemas.get_about.input, {
      fields: ["story", "story", "now", "contact", "principles"],
    });
  });
});
