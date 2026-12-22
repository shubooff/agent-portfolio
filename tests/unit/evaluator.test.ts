import { describe, expect, it } from "vitest";
import { cardsFor } from "../../src/lib/agent/cards";
import {
  citedIds,
  createEvaluate,
  droppedMessages,
  evaluate,
  returnedIds,
  verdictOf,
  type EvaluatorInput,
} from "../../src/lib/agent/evaluator";
import type { LedgerEntry } from "../../src/lib/agent/ledger";
import { draftContact, getAbout, getProjects, getRoles } from "../../src/lib/agent/tools";
import { registry } from "../../src/lib/content/registry";
import {
  EvalResultEventSchema,
  type AnswerCard,
  type EvalCheck,
  type FinishReason,
} from "../../src/lib/schema";

// The tool outputs are the real tools' over the committed content, so a case passes only on outputs
// the live path can produce. Where a case needs a value no tool returns (a broken output, a broken
// card), it plants one and says so.

const LIMITS = { maxSteps: 4, maxOutputTokens: 1200 } as const;

const roles = await getRoles({ role: "solutions architect" });
const projects = await getProjects({ role: "architect", detail: false });
const draft = await draftContact({ intent: "question" }, { question: "How do I contact Robin?" });
const contactOnly = await getAbout({ fields: ["contact"] });
const storyOnly = await getAbout({ fields: ["story"] });

function ok(callId: string, tool: LedgerEntry["tool"], output: unknown): LedgerEntry {
  return { callId, tool, input: {}, durationMs: 5, ok: true, output };
}

const ROLES = ok("c1", "get_roles", roles);
const PROJECTS = ok("c2", "get_projects", projects);
const ROLE_CARDS: readonly AnswerCard[] = cardsFor("get_roles", roles, { callId: "c1" });
const ROLE_ID = roles.roles[0]?.id ?? "";

type Step = { finishReason: FinishReason; outputTokens: number | null };
const step = (finishReason: FinishReason, outputTokens: number | null): Step => ({
  finishReason,
  outputTokens,
});

function input(overrides: Partial<EvaluatorInput> = {}): EvaluatorInput {
  return {
    cards: ROLE_CARDS,
    text: `He works as an architect [${ROLE_ID}].`,
    ledger: [ROLES],
    steps: [step("tool-calls", 74), step("stop", 120)],
    final: "stop",
    refused: 0,
    limits: LIMITS,
    ...overrides,
  };
}

function named(checks: readonly EvalCheck[], name: EvalCheck["name"]): EvalCheck {
  const found = checks.find((one) => one.name === name);
  if (found === undefined) throw new Error(`no ${name} check`);
  return found;
}

function failing(result: { checks: readonly EvalCheck[] }): string[] {
  return result.checks.filter((one) => !one.pass).map((one) => one.name);
}

it("the content has the role these cases cite", () => {
  expect(ROLE_ID).toMatch(/^role-/);
  expect(ROLE_CARDS.length).toBeGreaterThan(0);
});

describe("citedIds", () => {
  it("reads the [project-agent] form and nothing else, each id once", () => {
    expect(citedIds("see [role-x] and [skill-y], not [Role-z], (project-a) or [a b]")).toEqual([
      "role-x",
      "skill-y",
    ]);
    expect(citedIds("[role-x] and again [role-x]")).toEqual(["role-x"]);
  });

  // Only a content id, `<kind>-<slug>` with one of the five kinds, is a citation. A markdown link's
  // text and a checkbox are not.
  it("does not read a markdown link, a checkbox or a bracketed word as a citation", () => {
    expect(citedIds("See [the docs](https://example.com) and [project-a](https://x.dev).")).toEqual(
      [],
    );
    expect(citedIds("- [x] done\n- [ ] open\n[note] [todo-list] [a1]")).toEqual([]);
    expect(
      citedIds("[principle-a] [skill-b] [project-c] [role-d] [lab-e] [project-f] (link)"),
    ).toEqual(["principle-a", "skill-b", "project-c", "role-d", "lab-e", "project-f"]);
  });

  it("an answer with a link and a checkbox beside its citation is grounded", () => {
    const result = evaluate(
      input({
        text: `Architect [${ROLE_ID}]. More at [his site](https://example.com). [x] checked.`,
      }),
    );
    expect(named(result.checks, "grounding").pass).toBe(true);
  });

  // The about item and its contact block are cited by their own exact ids. No other word of those
  // kinds is an id.
  it("reads [about] and [contact] exactly, and no longer or capitalised word", () => {
    expect(citedIds("Write to him [contact]; his story [about].")).toEqual(["contact", "about"]);
    expect(
      citedIds("[About] [CONTACT] [contacts] [contact-form] [about-me] [contact](mailto:a@b.c)"),
    ).toEqual([]);
  });

  it("does not read a bracketed word longer than an id can be", () => {
    expect(citedIds(`[project-${"a".repeat(57)}]`)).toEqual([]);
    expect(citedIds(`[project-${"a".repeat(56)}]`)).toEqual([`project-${"a".repeat(56)}`]);
  });
});

describe("returnedIds", () => {
  it("reads the ids out of the ledger's own outputs, and nothing from a failed call", () => {
    expect([...returnedIds([ROLES])]).toContain(ROLE_ID);
    const failed: LedgerEntry = {
      callId: "c9",
      tool: "get_roles",
      input: {},
      durationMs: 3,
      ok: false,
      message: "the roles index could not be read",
    };
    expect([...returnedIds([failed])]).toEqual([]);
  });
});

describe("evaluate · a passing run", () => {
  it("passes all four checks, reads verified, and parses as an eval-result", () => {
    const result = evaluate(input());
    expect(result.checks.map((one) => one.name)).toEqual([
      "schema",
      "grounding",
      "tool-use",
      "completion",
    ]);
    expect(failing(result)).toEqual([]);
    expect(result.verdict).toBe("verified");
    const event = EvalResultEventSchema.safeParse({
      type: "eval-result",
      seq: 0,
      atMs: 0,
      ...result,
    });
    expect(event.success, event.error?.message).toBe(true);
  });

  it("says in each detail what it checked", () => {
    const { checks } = evaluate(input());
    expect(named(checks, "schema").detail).toBe(
      `1 output and ${String(ROLE_CARDS.length)} card${ROLE_CARDS.length === 1 ? "" : "s"} re-parsed`,
    );
    expect(named(checks, "grounding").detail).toBe(`cited ${ROLE_ID}; all returned`);
    expect(named(checks, "tool-use").detail).toBe("1 tool result");
    expect(named(checks, "completion").detail).toBe(
      "final reason stop · 2 / 4 steps · largest step 120 / 1200 tokens",
    );
  });
});

describe("evaluate · schema", () => {
  it("fails when a card does not re-parse at run time (planted: no tool builds this card)", () => {
    // Typed as a card and wrong at run time, the case the check exists for.
    const first = ROLE_CARDS[0];
    if (first === undefined) throw new Error("no card");
    const broken = { ...first, sourceIds: ["Not-An-Id"] } as AnswerCard;
    const result = evaluate(input({ cards: [broken] }));
    expect(failing(result)).toEqual(["schema"]);
    expect(result.verdict).toBe("failed");
    expect(named(result.checks, "schema").detail).toBe(
      `1 output and 1 card checked; card ${first.id} failed at sourceIds.0`,
    );
  });

  it("fails when a tool output in the ledger does not re-parse (planted: the tools parse their own)", () => {
    const broken = ok("c1", "get_roles", { ...roles, itemCount: -1 });
    const result = evaluate(input({ ledger: [broken, PROJECTS], text: "" }));
    expect(named(result.checks, "schema")).toEqual({
      name: "schema",
      pass: false,
      detail: "2 outputs and 1 card checked; get_roles output c1 failed at itemCount",
    });
  });

  it("names a card broken enough to lose its id by its place", () => {
    const result = evaluate(input({ cards: [null as unknown as AnswerCard] }));
    expect(named(result.checks, "schema").detail).toMatch(/card 1 failed at the value itself$/);
  });
});

describe("evaluate · grounding", () => {
  it("fails a citation of an id no tool returned in this run, even one the content holds", () => {
    // A project the content holds that this run's get_roles call did not return.
    const returned = returnedIds([ROLES]);
    const project = registry.projects.find((entry) => !returned.has(entry.id))?.id ?? "";
    expect(project).toMatch(/^project-/);
    const result = evaluate(input({ text: `Architect [${ROLE_ID}] and built [${project}].` }));
    expect(failing(result)).toEqual(["grounding"]);
    expect(result.verdict).toBe("failed");
    expect(named(result.checks, "grounding").detail).toBe(
      `cited ${ROLE_ID}, ${project}; not returned: ${project}`,
    );
  });

  it("fails text that cites nothing while tools returned ids", () => {
    const result = evaluate(input({ text: "He works as an architect." }));
    expect(failing(result)).toEqual(["grounding"]);
    expect(named(result.checks, "grounding").detail).toBe(
      `${String(returnedIds([ROLES]).size)} ids returned and none cited`,
    );
  });

  it("passes a run whose tools returned no ids and whose text cites none", () => {
    const empty = ok("c1", "get_roles", { roles: [], itemCount: 0 });
    const result = evaluate(input({ ledger: [empty], cards: [], text: "Nothing matched." }));
    expect(named(result.checks, "grounding")).toEqual({
      name: "grounding",
      pass: true,
      detail: "nothing cited and no tool returned ids",
    });
    // A tool ran and returned, so tool-use passes too.
    expect(named(result.checks, "tool-use").pass).toBe(true);
  });
});

// get_about with only the contact section, or only the story, returns no principle. The ids it
// reports are `contact` or `about`, and an answer cites them as it cites any other.
describe("evaluate · grounding of the about item and its contact block", () => {
  const CONTACT = ok("a1", "get_about", contactOnly);
  const DRAFT = ok("d1", "draft_contact", draft);
  const contactCards = [
    ...cardsFor("get_about", contactOnly, { callId: "a1" }),
    ...cardsFor("draft_contact", draft, { callId: "d1" }),
  ];

  it("passes a contact run whose text cites [contact], the one id get_about returned", () => {
    expect([...returnedIds([CONTACT, DRAFT])]).toEqual(["contact"]);
    const result = evaluate(
      input({
        ledger: [CONTACT, DRAFT],
        cards: contactCards,
        text: "Write to him at the address on the card [contact], or send the draft below.",
      }),
    );
    expect(named(result.checks, "grounding")).toEqual({
      name: "grounding",
      pass: true,
      detail: "cited contact; all returned",
    });
    expect(result.verdict).toBe("verified");
  });

  it("still fails a contact run whose text cites nothing", () => {
    const result = evaluate(
      input({ ledger: [CONTACT, DRAFT], cards: contactCards, text: "Write to him." }),
    );
    expect(failing(result)).toEqual(["grounding"]);
    expect(named(result.checks, "grounding").detail).toBe("1 id returned and none cited");
  });

  it("passes a story-only run cited [about], and fails one that cites [contact] it never returned", () => {
    const STORY = ok("a2", "get_about", storyOnly);
    const cards = cardsFor("get_about", storyOnly, { callId: "a2" });
    const cited = evaluate(input({ ledger: [STORY], cards, text: "He began in code [about]." }));
    expect(named(cited.checks, "grounding").pass).toBe(true);
    const wrong = evaluate(input({ ledger: [STORY], cards, text: "Reach him [contact]." }));
    expect(named(wrong.checks, "grounding").detail).toBe("cited contact; not returned: contact");
  });
});

describe("evaluate · tool-use", () => {
  it("is ungrounded when no tool returned, whatever else passed", () => {
    const result = evaluate(input({ ledger: [], cards: [], text: "He is a good fit." }));
    expect(failing(result)).toEqual(["tool-use"]);
    expect(result.verdict).toBe("ungrounded");
    expect(named(result.checks, "tool-use").detail).toBe("0 tool results and no draft");
  });

  it("is ungrounded when every call failed, and counts the failures", () => {
    const failed: LedgerEntry = {
      callId: "c1",
      tool: "get_roles",
      input: {},
      durationMs: 3,
      ok: false,
      message: "the roles index could not be read",
    };
    const result = evaluate(input({ ledger: [failed], cards: [], text: "" }));
    expect(result.verdict).toBe("ungrounded");
    expect(named(result.checks, "tool-use").detail).toBe(
      "0 tool results and no draft · 1 tool error",
    );
  });

  it("counts the calls the SDK refused, which the ledger never saw", () => {
    expect(named(evaluate(input({ refused: 2 })).checks, "tool-use").detail).toBe(
      "1 tool result · 2 tool errors",
    );
    const none = evaluate(input({ ledger: [], cards: [], text: "", refused: 1 }));
    expect(none.verdict).toBe("ungrounded");
    expect(named(none.checks, "tool-use").detail).toBe(
      "0 tool results and no draft · 1 tool error",
    );
  });

  it("is ungrounded when grounding failed as well: tool-use decides the verdict", () => {
    const result = evaluate(input({ ledger: [], cards: [], text: "Led [role-made-up]." }));
    expect(failing(result)).toEqual(["grounding", "tool-use"]);
    expect(result.verdict).toBe("ungrounded");
  });

  it("passes a contact run: a validated draft awaits a person, and the run is verified", () => {
    const contact = ok("k1", "draft_contact", draft);
    const cards = cardsFor("draft_contact", draft, { callId: "k1" });
    const result = evaluate(
      input({ ledger: [contact], cards, text: "", steps: [step("stop", 40)] }),
    );
    expect(named(result.checks, "tool-use")).toEqual({
      name: "tool-use",
      pass: true,
      detail: "a draft awaits a person",
    });
    expect(result.verdict).toBe("verified");
  });

  it("does not count a draft that fails its schema", () => {
    const contact = ok("k1", "draft_contact", { draft: { intent: "nope" } });
    const result = evaluate(input({ ledger: [contact], cards: [], text: "" }));
    expect(named(result.checks, "tool-use").pass).toBe(false);
  });
});

describe("evaluate · completion", () => {
  it("fails a step that finished on length", () => {
    const result = evaluate(input({ steps: [step("tool-calls", 74), step("length", 900)] }));
    expect(failing(result)).toEqual(["completion"]);
    expect(named(result.checks, "completion").detail).toBe(
      "final reason stop · 2 / 4 steps · largest step 900 / 1200 tokens",
    );
  });

  it("fails a final reason of tool-calls: the step limit stopped a model that wanted to go on", () => {
    const steps = [1, 2, 3, 4].map(() => step("tool-calls", 60));
    const result = evaluate(input({ steps, final: "tool-calls" }));
    expect(failing(result)).toEqual(["completion"]);
    expect(named(result.checks, "completion").detail).toBe(
      "final reason tool-calls · 4 / 4 steps · largest step 60 / 1200 tokens",
    );
  });

  it("fails a step whose output reached the per-step limit", () => {
    const result = evaluate(input({ steps: [step("tool-calls", 74), step("stop", 1200)] }));
    expect(failing(result)).toEqual(["completion"]);
  });

  it("fails any final reason but stop", () => {
    for (const final of ["length", "content-filter", "error", "other"] as const) {
      expect(failing(evaluate(input({ final }))), final).toEqual(["completion"]);
    }
  });

  it("passes two steps of 700 output tokens each: the limit is per step", () => {
    const result = evaluate(input({ steps: [step("tool-calls", 700), step("stop", 700)] }));
    expect(failing(result)).toEqual([]);
    expect(named(result.checks, "completion").detail).toBe(
      "final reason stop · 2 / 4 steps · largest step 700 / 1200 tokens",
    );
  });

  it("passes four steps that end on stop", () => {
    const steps = [step("tool-calls", 90), step("tool-calls", 80), step("tool-calls", 70)];
    const result = evaluate(input({ steps: [...steps, step("stop", 300)] }));
    expect(failing(result)).toEqual([]);
    expect(named(result.checks, "completion").detail).toContain("4 / 4 steps");
  });

  it("does not fail on a missing count, and says it was missing", () => {
    const some = evaluate(input({ steps: [step("tool-calls", 96), step("stop", null)] }));
    expect(named(some.checks, "completion")).toEqual({
      name: "completion",
      pass: true,
      detail: "final reason stop · 2 / 4 steps · largest step 96 / 1200 tokens · 1 count missing",
    });
    const none = evaluate(input({ steps: [step("stop", null)] }));
    expect(named(none.checks, "completion")).toEqual({
      name: "completion",
      pass: true,
      detail: "final reason stop · 1 / 4 steps · no step reported its output tokens",
    });
    // The reasons still decide.
    const cut = evaluate(input({ steps: [step("length", null)] }));
    expect(named(cut.checks, "completion").pass).toBe(false);
  });

  it("reports against the limits it was given, never its own", () => {
    const result = evaluate(
      input({ limits: { maxSteps: 2, maxOutputTokens: 100 }, steps: [step("stop", 120)] }),
    );
    expect(named(result.checks, "completion")).toEqual({
      name: "completion",
      pass: false,
      detail: "final reason stop · 1 / 2 steps · largest step 120 / 100 tokens",
    });
  });
});

describe("details and the verdict", () => {
  it("caps a detail at the event's 300 characters, whatever the text cites", () => {
    const many = Array.from({ length: 40 }, (_, index) => `[project-made-up-${String(index)}]`);
    const result = evaluate(input({ text: many.join(" ") }));
    const detail = named(result.checks, "grounding").detail;
    expect(detail.length).toBe(300);
    expect(detail.endsWith("…")).toBe(true);
    const event = EvalResultEventSchema.safeParse({
      type: "eval-result",
      seq: 0,
      atMs: 0,
      ...result,
    });
    expect(event.success, event.error?.message).toBe(true);
  });

  it("derives the verdict as the event schema does", () => {
    const pass = (name: EvalCheck["name"]): EvalCheck => ({ name, pass: true, detail: "x" });
    const fail = (name: EvalCheck["name"]): EvalCheck => ({ name, pass: false, detail: "x" });
    const all = ["schema", "grounding", "tool-use", "completion"] as const;
    expect(verdictOf(all.map(pass))).toBe("verified");
    for (const name of all) {
      const checks = all.map((one) => (one === name ? fail(one) : pass(one)));
      expect(verdictOf(checks)).toBe(name === "tool-use" ? "ungrounded" : "failed");
    }
  });

  it("is pure: the same run gives the same result", () => {
    expect(evaluate(input())).toEqual(evaluate(input()));
  });
});

describe("createEvaluate", () => {
  it("binds the limits to the adapter's seam", () => {
    const seam = createEvaluate({ maxSteps: 4, maxOutputTokens: 100 });
    const { limits: _limits, ...rest } = input();
    const result = seam({ ...rest, steps: [step("stop", 100)] });
    expect(named(result.checks, "completion").pass).toBe(false);
    expect(named(result.checks, "completion").detail).toContain("100 / 100 tokens");
  });
});

// `draft_contact` drops a message that is not in the question, but the ledger keeps what the model
// passed. The evaluator sees the dropped message and fails `grounding`: the model put words in the
// visitor's mouth.
describe("evaluate · a draft message that was not the visitor's", () => {
  const QUESTION =
    "Contact him twice: draft one message about hiring him and a second, separate draft about inviting him to give a talk.";
  const MODEL_MESSAGE =
    "Hello Robin, I came across your engineering portfolio and would like to talk about a possible role.";
  const CONTACT = ok("a1", "get_about", contactOnly);
  const TEXT = "Write to him at the address on the card [contact], or send the draft below.";

  async function contactRun(question: string, message: string | undefined) {
    const call =
      message === undefined ? { intent: "role" as const } : { intent: "role" as const, message };
    const output = await draftContact(call, { question });
    const entry: LedgerEntry = {
      callId: "d1",
      tool: "draft_contact",
      input: call,
      durationMs: 1,
      ok: true,
      output,
    };
    return evaluate(
      input({
        ledger: [CONTACT, entry],
        cards: [
          ...cardsFor("get_about", contactOnly, { callId: "a1" }),
          ...cardsFor("draft_contact", output, { callId: "d1" }),
        ],
        text: TEXT,
        steps: [step("tool-calls", 80), step("stop", 40)],
      }),
    );
  }

  it("fails grounding when the model wrote the message, and the run is not verified", async () => {
    const result = await contactRun(QUESTION, MODEL_MESSAGE);
    expect(failing(result)).toEqual(["grounding"]);
    expect(named(result.checks, "grounding").detail).toBe(
      "cited contact; all returned · a draft message not in the question was dropped",
    );
    expect(result.verdict).toBe("failed");
  });

  it("passes when the message is the visitor's own words", async () => {
    const result = await contactRun(
      "Contact him with this: I'd like to talk about a tech lead role in Berlin.",
      "I'd like to talk about a tech lead role in Berlin.",
    );
    expect(failing(result)).toEqual([]);
    expect(result.verdict).toBe("verified");
  });

  it("counts each draft whose message was dropped, and fails grounding with nothing cited", () => {
    const passed = { intent: "role", message: MODEL_MESSAGE };
    const emptied = { draft: { intent: "role", name: "", email: "", message: "" } };
    const entry = (callId: string): LedgerEntry => ({
      callId,
      tool: "draft_contact",
      input: passed,
      durationMs: 1,
      ok: true,
      output: emptied,
    });
    expect(droppedMessages([entry("d1"), entry("d2")])).toBe(2);
    const result = evaluate(input({ ledger: [entry("d1"), entry("d2")], cards: [], text: "" }));
    expect(named(result.checks, "grounding")).toEqual({
      name: "grounding",
      pass: false,
      detail:
        "nothing cited and no tool returned ids · 2 draft messages not in the question were dropped",
    });
  });

  it("does not count a kept message, a call without one or a failed call", () => {
    const kept = {
      callId: "d1",
      tool: "draft_contact",
      input: { intent: "role", message: "a tech lead role" },
      durationMs: 1,
      ok: true,
      output: { draft: { intent: "role", name: "", email: "", message: "a tech lead role." } },
    } as const;
    const none = {
      ...kept,
      callId: "d2",
      input: { intent: "role" },
      output: { draft: { intent: "role", name: "", email: "", message: "" } },
    };
    const failed: LedgerEntry = {
      callId: "d3",
      tool: "draft_contact",
      input: { intent: "role", message: "x" },
      durationMs: 1,
      ok: false,
      message: "no",
    };
    expect(droppedMessages([kept, none, failed])).toBe(0);
  });

  it("passes when the model passed no message", async () => {
    const result = await contactRun(QUESTION, undefined);
    expect(result.verdict).toBe("verified");
  });
});
