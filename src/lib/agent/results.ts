import { toolSchemas, type ToolName, type ToolOutput } from "@/lib/schema";

// What a tool's output means to the run: a summary line, how many items came back and their content
// ids. The answer cards cite only these ids, and the evaluator's grounding check compares with
// them. The output is parsed with the tool's own schema first; null means it did not match.

export type ResultFacts = {
  readonly summary: string;
  readonly itemCount: number;
  readonly sourceIds: readonly string[];
};

function count(n: number, one: string, many: string): string {
  return `${String(n)} ${n === 1 ? one : many}`;
}

function aboutFacts(output: ToolOutput<"get_about">): ResultFacts {
  const parts: string[] = [];
  if (output.story !== null) parts.push("story");
  if (output.principles !== null) {
    parts.push(count(output.principles.length, "principle", "principles"));
  }
  if (output.now !== null) parts.push("now");
  if (output.contact !== null) parts.push("contact");

  // The ids are read from the output the model saw, so every id reported here is one it can cite.
  const sourceIds: string[] = [];
  if (output.id !== null) sourceIds.push(output.id);
  for (const principle of output.principles ?? []) sourceIds.push(principle.id);
  if (output.contact !== null) sourceIds.push(output.contact.id);

  return { summary: parts.join(" · "), itemCount: output.itemCount, sourceIds };
}

export function resultFacts(tool: ToolName, output: unknown): ResultFacts | null {
  switch (tool) {
    case "get_about": {
      const parsed = toolSchemas.get_about.output.safeParse(output);
      return parsed.success ? aboutFacts(parsed.data) : null;
    }
    case "get_skills": {
      const parsed = toolSchemas.get_skills.output.safeParse(output);
      if (!parsed.success) return null;
      const { skills, itemCount } = parsed.data;
      const names = skills.reduce((sum, skill) => sum + skill.items.length, 0);
      return {
        summary: `${count(itemCount, "area", "areas")} · ${count(names, "skill", "skills")}`,
        itemCount,
        // A skill row names its proof projects with their titles, so they count as returned too.
        sourceIds: unique(skills.flatMap((skill) => [skill.id, ...skill.proof.map((p) => p.id)])),
      };
    }
    case "get_projects": {
      const parsed = toolSchemas.get_projects.output.safeParse(output);
      if (!parsed.success) return null;
      const { projects, itemCount } = parsed.data;
      return {
        summary: count(itemCount, "project", "projects"),
        itemCount,
        sourceIds: projects.map((project) => project.id),
      };
    }
    case "get_roles": {
      const parsed = toolSchemas.get_roles.output.safeParse(output);
      if (!parsed.success) return null;
      const { roles, itemCount } = parsed.data;
      return {
        summary: count(itemCount, "role", "roles"),
        itemCount,
        sourceIds: unique(roles.flatMap((role) => [role.id, ...role.proof.map((p) => p.id)])),
      };
    }
    case "get_lab": {
      const parsed = toolSchemas.get_lab.output.safeParse(output);
      if (!parsed.success) return null;
      const { items, itemCount } = parsed.data;
      return {
        summary: count(itemCount, "lab item", "lab items"),
        itemCount,
        sourceIds: items.map((item) => item.id),
      };
    }
    case "draft_contact": {
      const parsed = toolSchemas.draft_contact.output.safeParse(output);
      if (!parsed.success) return null;
      // A draft is not content, so it counts no item and cites nothing.
      return { summary: "draft · waits for you", itemCount: 0, sourceIds: [] };
    }
  }
}

function unique(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}
