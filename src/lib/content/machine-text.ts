import type { Registry } from "@/lib/content/build";
import { MCP_PATH } from "@/lib/content/mcp-snippet";
import { periodText } from "@/lib/period";
import type { Lab, Project, Role, Skill } from "@/lib/schema";

// The content as text for machines: `/llms.txt` and the Markdown view of `/`. Both follow the
// registry's stable order. Every line drawn from a sample item ends with the marker, so a reader
// that keeps one line still knows it is a sample.

export const SAMPLE_MARK = " (SAMPLE)";

export const RESUME_PATH = "/resume";
export const MARKDOWN_HEADER = "Accept: text/markdown";

export type MachineAccess = {
  // Null when the build had no site origin: paths are then printed alone, without a guessed host.
  readonly origin: string | null;
};

function mark(sample: boolean): string {
  return sample ? SAMPLE_MARK : "";
}

function list(values: readonly string[]): string {
  return values.join(", ");
}

function skillLine(skill: Skill): string {
  const items = list(skill.items.map((item) => `${item.name} (${item.level})`));
  const proof = skill.proof.length > 0 ? ` · proof: ${list(skill.proof)}` : "";
  return `- [${skill.id}] ${skill.area}: ${items}${proof}${mark(skill.sample)}`;
}

// Spaces and parentheses would end a Markdown link early, so the address carries their escapes.
function markdownLink(link: { readonly label: string; readonly href: string }): string {
  const href = new URL(link.href).href.replaceAll("(", "%28").replaceAll(")", "%29");
  return `[${link.label}](${href})`;
}

function figures(project: Project): string {
  return list(project.figures.map((figure) => `${figure.value} ${figure.label}`));
}

function projectLinks(project: Project): string {
  return list(project.links.map(markdownLink));
}

function roleLine(role: Role, present: string): string {
  const proof = role.proof.length > 0 ? ` · proof: ${list(role.proof)}` : "";
  const company = role.company === null ? "" : ` · ${role.company}`;
  return `- [${role.id}] ${role.title}${company} · ${periodText(role.period, present)} · ${role.scope}${proof}${mark(role.sample)}`;
}

function labLine(item: Lab): string {
  const href = item.href === null ? "" : ` · ${item.href}`;
  return `- [${item.id}] ${item.title} · ${item.status} · ${item.summary}${href}${mark(item.sample)}`;
}

const NOTHING_YET = "Nothing yet.";

function header(registry: Registry): string[] {
  const { identity } = registry.config;
  return [`# ${identity.name}`, "", `> ${identity.summary}${mark(identity.sample)}`, ""];
}

function sampleNote(registry: Registry): string[] {
  if (!registry.hasSamples) return [];
  const { name } = registry.config.identity;
  return [`Items marked${SAMPLE_MARK} are sample content, not yet ${name}'s own.`, ""];
}

function aboutLines(registry: Registry): string[] {
  const { about } = registry;
  const sample = mark(about.sample);
  return [
    "## About",
    "",
    `${about.story}${sample}`,
    "",
    "Principles:",
    "",
    ...about.principles.map((principle) => `- [${principle.id}] ${principle.text}${sample}`),
    "",
    `Now: ${about.now}${sample}`,
    "",
    `Availability: ${about.contact.availability}${sample}`,
    "",
  ];
}

function url(access: MachineAccess, path: string): string {
  return `${access.origin ?? ""}${path}`;
}

function machineAccessLines(registry: Registry, access: MachineAccess): string[] {
  const tools = registry.mcpTools;
  const mcp =
    tools.length === 0
      ? "- MCP server: off."
      : `- MCP server (Streamable HTTP, read only): ${url(access, MCP_PATH)} · tools: ${list(tools)}`;
  return [
    "## Machine access",
    "",
    mcp,
    `- Résumé, plain HTML: ${url(access, RESUME_PATH)}`,
    `- This content as Markdown: request ${url(access, "/")} with \`${MARKDOWN_HEADER}\``,
    "",
  ];
}

/** `/llms.txt`: plain text with Markdown headings. */
export function llmsTxt(registry: Registry, access: MachineAccess): string {
  const { identity, links, repository, ui } = registry.config;
  const present = ui.answer.present;
  const source =
    repository.visibility === "public" ? [`- [Source of this site](${repository.url})`] : [];
  const lines = [
    ...header(registry),
    `Role: ${identity.role}${mark(identity.sample)}`,
    `Location: ${identity.location}${mark(identity.sample)}`,
    "",
    ...sampleNote(registry),
    "## Links",
    "",
    ...links.map((link) => `- ${markdownLink(link)}`),
    ...source,
    "",
    ...aboutLines(registry),
    "## Skills",
    "",
    ...registry.skills.map(skillLine),
    "",
    "## Projects",
    "",
    ...registry.projects.flatMap((project) => [
      `### [${project.id}] ${project.title}${mark(project.sample)}`,
      "",
      `- Where: ${project.where}`,
      `- Role: ${project.role}`,
      `- Years: ${periodText(project.period, present)}`,
      `- Summary: ${project.summary}`,
      ...(project.figures.length > 0 ? [`- Figures: ${figures(project)}`] : []),
      ...(project.links.length > 0 ? [`- Links: ${projectLinks(project)}`] : []),
      "",
    ]),
    "## Roles",
    "",
    ...registry.roles.map((role) => roleLine(role, present)),
    "",
    "## Lab",
    "",
    ...(registry.lab.length === 0 ? [NOTHING_YET] : registry.lab.map(labLine)),
    "",
    ...machineAccessLines(registry, access),
  ];
  return lines.join("\n");
}

// A table cell holds one line, and a pipe would end the cell early.
function cell(text: string): string {
  return text.replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|");
}

/**
 * The Markdown view of `/`: the featured questions, then the sections of `/llms.txt` in fuller
 * form, with each project's detail and each skill area as a table.
 */
export function markdownView(registry: Registry): string {
  const { identity, ui } = registry.config;
  const present = ui.answer.present;
  const questions = registry.featured.filter((query) => query.source === "web");
  const lines = [
    ...header(registry),
    `**${identity.role}** · ${identity.location}${mark(identity.sample)}`,
    "",
    ...sampleNote(registry),
    `Ask the agent on this page, ${identity.uri}:`,
    "",
    ...questions.map((query) => `- ${query.prompt}`),
    "",
    ...aboutLines(registry),
    "## Skills",
    "",
    ...registry.skills.flatMap((skill) => [
      `### ${skill.area} [${skill.id}]${mark(skill.sample)}`,
      "",
      "| Skill | Level |",
      "| --- | --- |",
      ...skill.items.map((item) => `| ${cell(item.name)} | ${item.level} |`),
      "",
      ...(skill.proof.length > 0 ? [`Proof: ${list(skill.proof)}`, ""] : []),
    ]),
    "## Projects",
    "",
    ...registry.projects.flatMap((project) => [
      `### ${project.title} [${project.id}]${mark(project.sample)}`,
      "",
      `${project.where} · ${project.role} · ${periodText(project.period, present)}`,
      "",
      project.summary,
      "",
      project.detail,
      "",
      ...(project.figures.length > 0
        ? [...project.figures.map((figure) => `- **${figure.value}** ${figure.label}`), ""]
        : []),
      ...(project.links.length > 0 ? [`Links: ${projectLinks(project)}`, ""] : []),
    ]),
    "## Roles",
    "",
    "| Role | Company | Years | Scope | Proof |",
    "| --- | --- | --- | --- | --- |",
    ...registry.roles.map(
      (role) =>
        `| ${cell(role.title)} [${role.id}]${mark(role.sample)} | ${cell(role.company ?? "")} | ${periodText(role.period, present)} | ${cell(role.scope)} | ${list(role.proof)} |`,
    ),
    "",
    "## Lab",
    "",
    ...(registry.lab.length === 0 ? [NOTHING_YET] : registry.lab.map(labLine)),
    "",
  ];
  return lines.join("\n");
}
