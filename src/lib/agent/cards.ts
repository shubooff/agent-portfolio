import type { AnswerCard, ToolName, ToolOutput } from "@/lib/schema";

// The answer cards: one builder per tool, from its typed output to the cards the drawer shows. A
// builder reads only its arguments, so a card cannot show anything the tool did not return. Cards
// are not parsed here: the evaluator re-parses them and reports a failure as a verdict.

export interface CardContext {
  readonly callId: string;
}

// `Omit` over the union member by member, so each kind keeps its own fields.
type Unnumbered = AnswerCard extends infer Card
  ? Card extends AnswerCard
    ? Omit<Card, "id">
    : never
  : never;

type CardBuilder<K extends ToolName> = (
  output: ToolOutput<K>,
  context: CardContext,
) => readonly AnswerCard[];

// A skill or role card shows its proof projects' titles, so it is a sample when any of them is.
const builders: { readonly [K in ToolName]: CardBuilder<K> } = {
  get_about: (output, context) => {
    const sample = output.sample;
    const cards: Unnumbered[] = [];
    if (output.story !== null) {
      cards.push({ card: "story", sourceIds: ["about"], sample, story: output.story });
    }
    if (output.principles !== null) {
      cards.push({
        card: "principles",
        sourceIds: ["about", ...output.principles.map((principle) => principle.id)],
        sample,
        principles: output.principles,
      });
    }
    if (output.now !== null) {
      cards.push({ card: "now", sourceIds: ["about"], sample, now: output.now });
    }
    if (output.contact !== null) {
      const { id, email, availability, links } = output.contact;
      cards.push({ card: "contact", sourceIds: [id], sample, email, availability, links });
    }
    return numbered(cards, context);
  },

  get_skills: (output, context) =>
    numbered(
      output.skills.map((skill) => ({
        card: "skill",
        sourceIds: [skill.id, ...skill.proof.map((proof) => proof.id)],
        sample: skill.sample || skill.proof.some((proof) => proof.sample),
        area: skill.area,
        items: skill.items,
        proof: skill.proof,
      })),
      context,
    ),

  get_projects: (output, context) =>
    numbered(
      output.projects.map(({ id, sample, ...project }) => ({
        card: "project",
        sourceIds: [id],
        sample,
        ...project,
      })),
      context,
    ),

  get_roles: (output, context) =>
    numbered(
      output.roles.map((role) => ({
        card: "role",
        sourceIds: [role.id, ...role.proof.map((proof) => proof.id)],
        sample: role.sample || role.proof.some((proof) => proof.sample),
        title: role.title,
        company: role.company,
        period: role.period,
        scope: role.scope,
        proof: role.proof,
      })),
      context,
    ),

  get_lab: (output, context) =>
    numbered(
      output.items.map(({ id, sample, ...item }) => ({
        card: "lab",
        sourceIds: [id],
        sample,
        ...item,
      })),
      context,
    ),

  // A draft cites nothing. Whether it was sent or denied is derived from the events, never stored
  // on the card.
  draft_contact: (output, context) =>
    numbered(
      [
        {
          card: "draft",
          sourceIds: [],
          sample: false,
          callId: context.callId,
          draft: output.draft,
        },
      ],
      context,
    ),
};

// `<callId>-<n>`, unique within a run because call ids are.
function numbered(cards: readonly Unnumbered[], context: CardContext): readonly AnswerCard[] {
  return cards.map((card, n) => ({ ...card, id: `${context.callId}-${String(n)}` }));
}

export function cardsFor<K extends ToolName>(
  tool: K,
  output: ToolOutput<K>,
  context: CardContext,
): readonly AnswerCard[] {
  const build: CardBuilder<K> = builders[tool];
  return build(output, context);
}
