import * as z from "zod";
import { normalise, words } from "../normalise";
import { MAX_PROMPT_CHARS, MAX_STEPS } from "./limits";
import {
  ContextCardIdSchema,
  GateCheckNameSchema,
  IdSchema,
  LoopStepSchema,
  QueryIdSchema,
  SampleSchema,
  ToolNameSchema,
  UriSchema,
} from "./shared";

// A phone shows only the first three suggestion chips (see `ask.css`), so a later one must also be
// reachable as a follow-up.
export const PHONE_SUGGESTIONS = 3;

export const AgentLinkSchema = z.strictObject({
  label: z.string().min(1).max(40),
  href: z.url(),
  kind: z.enum(["github", "linkedin", "email", "other"]),
});

// GitHub's own naming rules. An owner is 1 to 39 letters, digits and single hyphens, neither first
// nor last. A repository name is 1 to 100 letters, digits, `.`, `-` and `_`, is not `.` or `..`,
// and does not end in `.git`.
const GITHUB_OWNER = "[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}";
const GITHUB_NAME = "(?!\\.\\.?$)(?!.*\\.[Gg][Ii][Tt]$)[A-Za-z0-9._-]{1,100}";
export const GITHUB_REPOSITORY_URL = new RegExp(
  `^https:\\/\\/github\\.com\\/${GITHUB_OWNER}\\/${GITHUB_NAME}$`,
);
// The site's own repository. While it is `private`, the page shows no version and no link to it.
export const RepositorySchema = z.strictObject({
  url: z.url().regex(GITHUB_REPOSITORY_URL),
  visibility: z.enum(["private", "public"]),
});

export const ToolConfigSchema = z.strictObject({
  name: ToolNameSchema,
  title: z.string().min(1).max(32),
  // The card's short line. The description, written for the model and MCP, is too long for a card.
  caption: z.string().min(1).max(32),
  description: z.string().min(1).max(240),
  // What it returns, in a few words, for the MCP tab.
  returns: z.string().min(1).max(40),
  // `later` means there is no implementation yet, and the card says so.
  status: z.enum(["built", "later"]),
  mcp: z.enum(["exposed", "later", "never"]),
  // The featured query its card plays when clicked; null for none, as a `later` tool must have.
  query: QueryIdSchema.nullable(),
});

export const ContextCardSchema = z.strictObject({
  id: ContextCardIdSchema,
  title: z.string().min(1).max(32),
  caption: z.string().min(1).max(60),
  // Which event field replaces the caption during a run.
  shows: z.enum(["none", "prompt-chars", "tool-count", "step"]),
});

export const McpQueryInputSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]),
);

export const FeaturedQuerySchema = z.strictObject({
  id: QueryIdSchema,
  chip: z.string().min(1).max(48),
  prompt: z.string().min(1).max(MAX_PROMPT_CHARS),
  source: z.enum(["web", "mcp"]),
  // The one call the recorder makes for an MCP query; present exactly when source is 'mcp'.
  mcp: z
    .strictObject({
      tool: ToolNameSchema,
      input: McpQueryInputSchema,
    })
    .optional(),
  followUps: z.array(QueryIdSchema).max(3),
});

export const DrawerTabSchema = z.enum(["answer", "trace", "mcp", "colophon"]);

export const StackPackageSchema = z.enum(["next", "ai", "mcp-handler", "zod", "zustand"]);

// Where a stack row's text puts the package's installed major version.
export const MAJOR_SLOT = "{major}";

// A line of interface copy. Everything the page says comes from the config, never from a component.
function copy(max: number) {
  return z.string().min(1).max(max);
}

// Copy with one placeholder, which the page fills with a figure it read from a response.
function filled(max: number, placeholder: string) {
  return copy(max).refine((text) => text.split(placeholder).length === 2, {
    message: `must hold ${placeholder} exactly once`,
  });
}

// A column: its accessible name and the two-part head drawn above its cards.
const HeadingSchema = z.strictObject({ label: copy(60), title: copy(24), note: copy(24) });
const PaneHeadSchema = z.strictObject({ kicker: copy(60), title: copy(80), line: copy(320) });

// The interface copy. Lists are in screen order.
export const UiSchema = z.strictObject({
  top: z.strictObject({
    replayTitle: copy(60), // the brand button's title: it replays the boot sequence
    sourceLabel: copy(60), // the GitHub button's accessible name
    source: copy(16), // the GitHub button's visible word, beside the mark
    badge: copy(16), // the REPLAY badge before any run
    badgeTitle: copy(80),
    resume: copy(24), // the link to the plain résumé page
  }),
  // The boot overlay's labels and units. The page computes the values beside them, so none of these
  // may be a claim such as `ok` or `ready`.
  boot: z.strictObject({
    skipKey: copy(40), // the skip hint on a fine pointer
    skipTap: copy(40), // the skip hint on a coarse pointer
    identity: copy(24),
    content: copy(24),
    items: copy(16),
    sample: copy(16),
    tools: copy(24),
    gate: copy(24),
    checks: copy(16),
    mcp: copy(24),
    exposed: copy(24),
    model: copy(24),
    limits: copy(24),
    chars: copy(16),
    steps: copy(16),
    tokens: copy(16),
    release: copy(24),
  }),
  context: HeadingSchema,
  ask: z.strictObject({
    region: copy(32), // the region's accessible name
    label: copy(60), // the input's accessible name
    // The wide one names the commands too, where there is room for it.
    placeholder: copy(40),
    placeholderWide: copy(80),
    submit: copy(16),
    asking: copy(16),
    chips: z.array(QueryIdSchema).min(1).max(5), // the suggestion chips under the box
    noScript: copy(120), // what the box says without JavaScript
    noScriptLink: copy(40),
    // Under the box when a free question is asked while live questions are off here or on the
    // server.
    liveOff: copy(200),
    // Under the box while live mode is on: a question asked during another, the server's refusals,
    // a request with no readable answer, and lines of a live run that were not events.
    // `rateLimitedLater` stands in when `Retry-After` gave no time. `refused` and `unreadable` are
    // followed by the HTTP status.
    live: z.strictObject({
      busy: copy(200),
      resting: copy(200),
      rateLimited: filled(200, "{minutes}"),
      rateLimitedLater: copy(200),
      refused: copy(120),
      unreachable: copy(200),
      unreadable: copy(120),
      dropped: filled(200, "{count}"),
    }),
  }),
  agent: z.strictObject({
    label: copy(32), // the region's accessible name
    name: copy(32),
    idle: copy(80), // the think line at rest
    skip: copy(12), // the button that shows the rest of a run at once
    loop: z
      .array(z.strictObject({ step: LoopStepSchema, name: copy(16), caption: copy(32) }))
      .length(LoopStepSchema.options.length),
  }),
  timeline: z.strictObject({ title: copy(32), idle: copy(32), empty: copy(160) }),
  // The words a ticket adds to the event's own fields. The tags follow the call's `#n`.
  tickets: z.strictObject({
    question: copy(16),
    answer: copy(16),
    call: copy(8),
    result: copy(8),
  }),
  tools: HeadingSchema,
  drawer: z.strictObject({
    label: copy(80),
    tabsLabel: copy(32),
    tabs: z
      .array(z.strictObject({ tab: DrawerTabSchema, label: copy(16) }))
      .length(DrawerTabSchema.options.length),
    status: copy(60), // the status line before any run
    toggle: copy(60), // the toggle's accessible name
  }),
  welcome: z.strictObject({
    kicker: copy(24),
    title: copy(80),
    line: copy(320),
    cards: z.array(z.strictObject({ kicker: copy(24), title: copy(60), text: copy(120) })).max(3),
    startLabel: copy(16),
    start: z.array(QueryIdSchema).max(3),
  }),
  // The Answer tab's own words during and after a run.
  answer: z.strictObject({
    kicker: copy(24), // over a finished or landing answer
    composing: copy(24), // over the skeleton while the run composes
    refused: copy(24),
    // Over a run the model's provider declined, and the sentence that says so.
    declined: copy(24),
    declinedLine: copy(160),
    error: copy(24),
    sources: copy(24),
    next: copy(24), // before the follow-up and suggestion chips
    sample: copy(16), // the tag on a card that shows a sample
    proof: copy(16), // before the projects a skill or role card cites
    present: copy(16), // a role's period that has not ended
  }),
  // The Trace tab. `totals` is an accessible name, and `dropped` explains a dropped count.
  trace: z.strictObject({
    empty: copy(160),
    views: z.strictObject({ label: copy(32), events: copy(16), json: copy(16) }),
    totals: copy(32),
    dropped: copy(120),
  }),
  // The page's one live region: the sentence for an approval request. Every other announcement is a
  // label the page already shows.
  live: z.strictObject({ approval: copy(120) }),
  // The draft card. `mock` is the line under a send that was mocked. `noReason` is the failure line
  // when the server's answer could not be read; the HTTP status follows it.
  contact: z.strictObject({
    kicker: copy(24),
    draft: copy(24),
    sent: copy(24),
    title: copy(60),
    fields: z.strictObject({ name: copy(24), email: copy(24), message: copy(24) }),
    errors: z.strictObject({ name: copy(80), email: copy(80), message: copy(80) }),
    approve: copy(24),
    deny: copy(24),
    again: copy(24),
    sending: copy(60),
    notSent: copy(24),
    denied: copy(120),
    mock: copy(120),
    direct: copy(60), // before the address from the content, for a visitor who prefers email
    noReason: copy(120),
  }),
  mcp: z.strictObject({
    ...PaneHeadSchema.shape,
    tag: copy(8), // the tag on a tool card MCP exposes
    exposure: z.strictObject({ exposed: copy(16), later: copy(16), never: copy(16) }),
    // The install snippet's button, and what it says for a moment after a copy.
    copy: copy(16),
    copied: copy(16),
    // Shown instead of the snippet when the build had no site origin.
    noOrigin: copy(160),
    replay: copy(32), // the button that replays the recorded MCP call
    request: copy(16), // the recorded call's two parts
    response: copy(40),
    method: copy(24), // the MCP method the request names
  }),
  colophon: z.strictObject({
    ...PaneHeadSchema.shape,
    sourceLabel: copy(24),
    // The source row's value while the repository is private.
    sourcePrivate: copy(40),
    versionLabel: copy(24),
    // The version row's value while the repository is private.
    versionPrivate: copy(40),
    // The build rows. `{major}` in the text is the package's installed major version, and a row is
    // not shown when its package is not installed.
    stack: z
      .array(
        z.strictObject({
          label: copy(16),
          package: StackPackageSchema.nullable(),
          text: copy(80),
        }),
      )
      .max(8),
    rulesTitle: copy(24),
    // The house rules, each a plain sentence with its number.
    rules: z
      .array(z.strictObject({ rule: z.int().min(1).max(99), text: copy(120) }))
      .min(1)
      .max(12),
    signature: copy(60), // after the name and the version on the last line
  }),
  // The plain résumé page.
  resume: z.strictObject({
    title: copy(24),
    back: copy(40),
    links: copy(24),
    about: copy(24),
    principles: copy(24),
    now: copy(24),
    availability: copy(24),
    roles: copy(24),
    projects: copy(24),
    skills: copy(24),
    lab: copy(24),
    columns: z.strictObject({ area: copy(16), skill: copy(16), level: copy(16) }),
    proof: copy(16), // before the projects a role cites
    present: copy(16), // a role's period that has not ended
    sample: copy(16), // the tag on every sample item
  }),
});

export const CommandActionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("replay"), queryId: QueryIdSchema }),
  z.strictObject({ kind: z.literal("tab"), tab: DrawerTabSchema, anchor: IdSchema.nullable() }),
  z.strictObject({ kind: z.literal("boot") }),
  z.strictObject({ kind: z.literal("help") }),
]);

export const CommandSchema = z.strictObject({
  name: z.string().regex(/^[a-z]{2,16}$/),
  description: z.string().min(1).max(60),
  action: CommandActionSchema,
});

function duplicates(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) repeated.add(value);
    seen.add(value);
  }
  return [...repeated];
}

export const AgentConfigSchema = z
  .strictObject({
    identity: z.strictObject({
      uri: UriSchema,
      name: z.string().min(1).max(60),
      firstName: z.string().min(1).max(30),
      // How the agent refers to the person: "they", "them", "their".
      pronouns: z.strictObject({
        subject: z.string().min(2).max(12),
        object: z.string().min(2).max(12),
        possessive: z.string().min(2).max(12),
      }),
      role: z.string().min(1).max(60),
      summary: z.string().min(1).max(280),
      location: z.string().min(1).max(60),
      sample: SampleSchema,
    }),
    evaluator: z.strictObject({
      uri: UriSchema,
      label: z.string().min(1).max(40),
    }),
    // The one switch for every surface that shows the release or links the repository.
    repository: RepositorySchema,
    // The MCP server's name, in the install snippet and in the server itself.
    mcp: z.strictObject({ name: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/) }),
    links: z.array(AgentLinkSchema).min(1),
    model: z.strictObject({
      id: z.string().min(1),
      maxOutputTokens: z.number().int().positive(),
      maxSteps: z.number().int().positive().max(MAX_STEPS),
      maxPromptChars: z.number().int().positive().max(MAX_PROMPT_CHARS),
    }),
    tools: z.array(ToolConfigSchema).length(ToolNameSchema.options.length),
    contextCards: z.array(ContextCardSchema).length(ContextCardIdSchema.options.length),
    gate: z.strictObject({
      label: z.string().min(1).max(24), // the gate card's label
      // The four checks in the card's order.
      checks: z
        .array(z.strictObject({ name: GateCheckNameSchema, label: z.string().min(1).max(24) }))
        .length(GateCheckNameSchema.options.length),
      injectionPhrases: z.array(z.string().min(4).max(80)).min(1),
      topicKeywords: z.array(z.string().min(2).max(40)).min(1),
    }),
    featuredQueries: z.array(FeaturedQuerySchema).min(1),
    commands: z.array(CommandSchema).min(1),
    features: z.strictObject({
      livePrompts: z.boolean(),
      mcp: z.boolean(),
      idleHeartbeat: z.boolean(),
      // Whether a first visit starts with the intro. The brand button and `/replay` play it either
      // way.
      intro: z.boolean(),
    }),
    ui: UiSchema,
  })
  .superRefine((config, ctx) => {
    // Every tool exactly once.
    const toolNames = config.tools.map((tool) => tool.name);
    for (const name of duplicates(toolNames)) {
      ctx.addIssue({ code: "custom", path: ["tools"], message: `tool '${name}' is listed twice` });
    }
    for (const name of ToolNameSchema.options) {
      if (!toolNames.includes(name)) {
        ctx.addIssue({ code: "custom", path: ["tools"], message: `tool '${name}' is missing` });
      }
    }

    // MCP never exposes draft_contact, and a tool with no implementation cannot be served.
    config.tools.forEach((tool, index) => {
      if (tool.name === "draft_contact" && tool.mcp !== "never") {
        ctx.addIssue({
          code: "custom",
          path: ["tools", index, "mcp"],
          message: "draft_contact must have mcp 'never'",
        });
      }
      if (tool.status === "later" && tool.mcp !== "later") {
        ctx.addIssue({
          code: "custom",
          path: ["tools", index, "mcp"],
          message: `tool '${tool.name}' is 'later', so its mcp must be 'later'`,
        });
      }
    });

    // Every context card exactly once.
    const cardIds = config.contextCards.map((card) => card.id);
    for (const id of duplicates(cardIds)) {
      ctx.addIssue({
        code: "custom",
        path: ["contextCards"],
        message: `context card '${id}' is listed twice`,
      });
    }
    for (const id of ContextCardIdSchema.options) {
      if (!cardIds.includes(id)) {
        ctx.addIssue({
          code: "custom",
          path: ["contextCards"],
          message: `context card '${id}' is missing`,
        });
      }
    }

    // Featured queries: unique ids, `mcp` exactly for MCP queries, an MCP query's tool built and
    // exposed, follow-ups naming another featured query.
    const queryIds = config.featuredQueries.map((query) => query.id);
    for (const id of duplicates(queryIds)) {
      ctx.addIssue({
        code: "custom",
        path: ["featuredQueries"],
        message: `featured query '${id}' is listed twice`,
      });
    }
    config.featuredQueries.forEach((query, index) => {
      const path = ["featuredQueries", index];
      if (query.source === "mcp" && query.mcp === undefined) {
        ctx.addIssue({
          code: "custom",
          path: [...path, "mcp"],
          message: "an MCP query needs mcp",
        });
      }
      if (query.source === "web" && query.mcp !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: [...path, "mcp"],
          message: "only an MCP query has mcp",
        });
      }
      if (query.mcp !== undefined) {
        const { tool: name } = query.mcp;
        const tool = config.tools.find((candidate) => candidate.name === name);
        if (tool === undefined || tool.status !== "built" || tool.mcp !== "exposed") {
          ctx.addIssue({
            code: "custom",
            path: [...path, "mcp", "tool"],
            message: `tool '${name}' is not built and exposed over MCP`,
          });
        }
      }
      query.followUps.forEach((followUp, followUpIndex) => {
        if (followUp === query.id || !queryIds.includes(followUp)) {
          ctx.addIssue({
            code: "custom",
            path: [...path, "followUps", followUpIndex],
            message: `follow-up '${followUp}' names no other featured query`,
          });
        }
      });
    });

    // Commands: unique names; a replay names a featured query.
    for (const name of duplicates(config.commands.map((command) => command.name))) {
      ctx.addIssue({
        code: "custom",
        path: ["commands"],
        message: `command '${name}' is listed twice`,
      });
    }
    config.commands.forEach((command, index) => {
      if (command.action.kind === "replay" && !queryIds.includes(command.action.queryId)) {
        ctx.addIssue({
          code: "custom",
          path: ["commands", index, "action", "queryId"],
          message: `command '${command.name}' replays '${command.action.queryId}', which is no featured query`,
        });
      }
    });

    // A tool card's query names a featured query; a `later` tool plays none.
    config.tools.forEach((tool, index) => {
      if (tool.query === null) return;
      if (tool.status === "later") {
        ctx.addIssue({
          code: "custom",
          path: ["tools", index, "query"],
          message: `tool '${tool.name}' is 'later', so its card plays no query`,
        });
      }
      if (!queryIds.includes(tool.query)) {
        ctx.addIssue({
          code: "custom",
          path: ["tools", index, "query"],
          message: `tool '${tool.name}' plays '${tool.query}', which is no featured query`,
        });
      }
    });

    // Gate lists: lower case, trimmed, unique within each list.
    for (const list of ["injectionPhrases", "topicKeywords"] as const) {
      const entries = config.gate[list];
      entries.forEach((entry, index) => {
        if (entry !== entry.trim().toLowerCase()) {
          ctx.addIssue({
            code: "custom",
            path: ["gate", list, index],
            message: `'${entry}' must be lower case and trimmed`,
          });
        }
      });
      for (const entry of duplicates(entries)) {
        ctx.addIssue({
          code: "custom",
          path: ["gate", list],
          message: `'${entry}' is listed twice`,
        });
      }
    }
    // The gate matches a topic keyword against one word of the normalised question, so a keyword of
    // two words, or one not in its normalised form, could never match.
    config.gate.topicKeywords.forEach((entry, index) => {
      const own = words(normalise(entry));
      if (own.length !== 1 || own[0] !== entry) {
        ctx.addIssue({
          code: "custom",
          path: ["gate", "topicKeywords", index],
          message: `'${entry}' must be one word in its normalised form`,
        });
      }
    });

    // Each gate check, loop step and drawer tab exactly once; the chips name featured queries.
    const once = (path: string[], names: readonly string[], all: readonly string[]): void => {
      for (const name of duplicates(names)) {
        ctx.addIssue({ code: "custom", path, message: `'${name}' is listed twice` });
      }
      for (const name of all) {
        if (!names.includes(name)) {
          ctx.addIssue({ code: "custom", path, message: `'${name}' is missing` });
        }
      }
    };
    once(
      ["gate", "checks"],
      config.gate.checks.map((check) => check.name),
      GateCheckNameSchema.options,
    );
    once(
      ["ui", "agent", "loop"],
      config.ui.agent.loop.map((step) => step.step),
      LoopStepSchema.options,
    );
    once(
      ["ui", "drawer", "tabs"],
      config.ui.drawer.tabs.map((tab) => tab.tab),
      DrawerTabSchema.options,
    );
    const chipLists = [
      ["ask", config.ui.ask.chips],
      ["welcome", config.ui.welcome.start],
    ] as const;
    for (const [list, ids] of chipLists) {
      ids.forEach((id, index) => {
        if (!queryIds.includes(id)) {
          ctx.addIssue({
            code: "custom",
            path: ["ui", list, list === "ask" ? "chips" : "start", index],
            message: `chip '${id}' names no featured query`,
          });
        }
      });
    }

    // Every web query can be reached: it is a suggestion or another query's follow-up, and a
    // suggestion that a phone hides is a follow-up too. The MCP tab plays the MCP query.
    const followed = new Set(config.featuredQueries.flatMap((query) => query.followUps));
    config.featuredQueries.forEach((query, index) => {
      if (query.source !== "web") return;
      if (!config.ui.ask.chips.includes(query.id) && !followed.has(query.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["featuredQueries", index],
          message: `featured query '${query.id}' is neither a suggestion nor another query's follow-up`,
        });
      }
    });
    config.ui.ask.chips.forEach((id, index) => {
      if (index < PHONE_SUGGESTIONS || followed.has(id)) return;
      ctx.addIssue({
        code: "custom",
        path: ["ui", "ask", "chips", index],
        message: `chip '${id}' is not shown on a phone and is no query's follow-up`,
      });
    });

    // The Colophon: unique row labels, which key the rows on the page; each package named at most
    // once, with its major version shown exactly then; each house rule listed once.
    const { stack, rules } = config.ui.colophon;
    for (const label of duplicates(stack.map((row) => row.label))) {
      ctx.addIssue({
        code: "custom",
        path: ["ui", "colophon", "stack"],
        message: `stack row '${label}' is listed twice`,
      });
    }
    const packages = stack.flatMap((row) => (row.package === null ? [] : [row.package]));
    for (const name of duplicates(packages)) {
      ctx.addIssue({
        code: "custom",
        path: ["ui", "colophon", "stack"],
        message: `package '${name}' has two rows`,
      });
    }
    stack.forEach((row, index) => {
      if (row.text.includes(MAJOR_SLOT) !== (row.package !== null)) {
        ctx.addIssue({
          code: "custom",
          path: ["ui", "colophon", "stack", index, "text"],
          message: `a row shows ${MAJOR_SLOT} exactly when it names a package`,
        });
      }
    });
    for (const rule of duplicates(rules.map((entry) => String(entry.rule)))) {
      ctx.addIssue({
        code: "custom",
        path: ["ui", "colophon", "rules"],
        message: `rule ${rule} is listed twice`,
      });
    }
  });

export type Repository = z.infer<typeof RepositorySchema>;
export type ToolConfig = z.infer<typeof ToolConfigSchema>;
export type ContextCard = z.infer<typeof ContextCardSchema>;
export type FeaturedQuery = z.infer<typeof FeaturedQuerySchema>;
export type DrawerTab = z.infer<typeof DrawerTabSchema>;
export type StackPackage = z.infer<typeof StackPackageSchema>;
export type Ui = z.infer<typeof UiSchema>;
export type Command = z.infer<typeof CommandSchema>;
export type AgentConfig = z.infer<typeof AgentConfigSchema>;
