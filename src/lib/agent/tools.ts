import { registry } from "@/lib/content/registry";
import {
  AboutFieldSchema,
  toolSchemas,
  type Proof,
  type ToolInput,
  type ToolOutput,
} from "@/lib/schema";
import { visitorWords } from "./visitor-words";

// The agent's tools: pure functions over the content registry, with no model, network or clock.
// Each one parses its input and its output, so a caller that skipped validation cannot get around
// it.

// The registry's build already refuses a proof id that names no project, so a miss here is a bug.
function proofOf(ids: readonly string[]): Proof[] {
  return ids.map((id) => {
    const project = registry.projects.find((candidate) => candidate.id === id);
    if (project === undefined) throw new Error(`proof names '${id}', which is not a project`);
    return { id: project.id, title: project.title, sample: project.sample };
  });
}

function includesIgnoringCase(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.toLowerCase());
}

export async function getAbout(input: ToolInput<"get_about">): Promise<ToolOutput<"get_about">> {
  const { fields } = toolSchemas.get_about.input.parse(input);
  const asked = new Set(fields ?? AboutFieldSchema.options);
  const { about, config } = registry;

  const ofTheItem = asked.has("story") || asked.has("principles") || asked.has("now");
  return toolSchemas.get_about.output.parse({
    id: ofTheItem ? about.id : null,
    story: asked.has("story") ? about.story : null,
    principles: asked.has("principles") ? about.principles : null,
    now: asked.has("now") ? about.now : null,
    // The links are configuration, not content.
    contact: asked.has("contact")
      ? {
          id: about.contact.id,
          email: about.contact.email,
          availability: about.contact.availability,
          links: config.links,
        }
      : null,
    sample: about.sample,
    itemCount: asked.size,
  });
}

function words(text: string): readonly string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);
}

// Whether every given word is one of the text's words or, at two letters or more, starts one.
function holdsEveryWord(text: string, given: readonly string[]): boolean {
  const own = words(text);
  return given.every((word) =>
    own.some((candidate) => candidate === word || (word.length >= 2 && candidate.startsWith(word))),
  );
}

// The skills a question about `area` means: an exact area name first, then areas whose words match
// ("backend" finds "Backend and APIs"), then areas holding a skill whose name matches ("GraphQL").
// An unknown area gives an empty answer, not an error.
function skillsOfArea(area: string): typeof registry.skills {
  const exact = registry.skills.filter(
    (skill) => skill.area.toLowerCase() === area.trim().toLowerCase(),
  );
  if (exact.length > 0) return exact;
  const given = words(area);
  if (given.length === 0) return [];
  const byArea = registry.skills.filter((skill) => holdsEveryWord(skill.area, given));
  if (byArea.length > 0) return byArea;
  return registry.skills.filter((skill) =>
    skill.items.some((item) => holdsEveryWord(item.name, given)),
  );
}

export async function getSkills(input: ToolInput<"get_skills">): Promise<ToolOutput<"get_skills">> {
  const { area } = toolSchemas.get_skills.input.parse(input);
  const skills = area === undefined ? registry.skills : skillsOfArea(area);

  return toolSchemas.get_skills.output.parse({
    skills: skills.map((skill) => ({
      id: skill.id,
      area: skill.area,
      items: skill.items,
      proof: proofOf(skill.proof),
      sample: skill.sample,
    })),
    itemCount: skills.length,
  });
}

export async function getProjects(
  input: ToolInput<"get_projects">,
): Promise<ToolOutput<"get_projects">> {
  const { id, role, detail } = toolSchemas.get_projects.input.parse(input);
  const projects = registry.projects.filter(
    (project) =>
      (id === undefined || project.id === id) &&
      (role === undefined || includesIgnoringCase(project.role, role)),
  );

  return toolSchemas.get_projects.output.parse({
    projects: projects.map((project) => ({
      id: project.id,
      title: project.title,
      where: project.where,
      role: project.role,
      period: project.period,
      text: detail ? project.detail : project.summary,
      figures: project.figures,
      tags: project.tags,
      links: project.links,
      sample: project.sample,
    })),
    itemCount: projects.length,
  });
}

export async function getRoles(input: ToolInput<"get_roles">): Promise<ToolOutput<"get_roles">> {
  const { role } = toolSchemas.get_roles.input.parse(input);
  const roles = registry.roles.filter(
    (entry) => role === undefined || includesIgnoringCase(entry.title, role),
  );

  return toolSchemas.get_roles.output.parse({
    roles: roles.map((entry) => ({
      id: entry.id,
      title: entry.title,
      company: entry.company,
      period: entry.period,
      scope: entry.scope,
      proof: proofOf(entry.proof),
      sample: entry.sample,
    })),
    itemCount: roles.length,
  });
}

// The input is empty on purpose: there are only a few items, and a filter the model guesses wrong
// would turn a good question into an empty answer.
export async function getLab(input: ToolInput<"get_lab">): Promise<ToolOutput<"get_lab">> {
  toolSchemas.get_lab.input.parse(input);

  return toolSchemas.get_lab.output.parse({
    items: registry.lab.map((item) => ({
      id: item.id,
      title: item.title,
      summary: item.summary,
      status: item.status,
      href: item.href,
      sample: item.sample,
    })),
    itemCount: registry.lab.length,
  });
}

// What the runtime, never the model, tells `draft_contact`: the visitor's question.
export type DraftContext = { readonly question: string };

// Never sends; `POST /api/contact` is the only sender. The name and the address stay empty because
// the model cannot know who the visitor is. The message is kept only as the visitor's own words
// from the question, so the model cannot write one in their name.
export async function draftContact(
  input: ToolInput<"draft_contact">,
  context: DraftContext,
): Promise<ToolOutput<"draft_contact">> {
  const { intent, message } = toolSchemas.draft_contact.input.parse(input);

  return toolSchemas.draft_contact.output.parse({
    draft: { intent, name: "", email: "", message: visitorWords(message, context.question) },
  });
}
