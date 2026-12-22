import { tool, type ToolSet } from "ai";
import { registry } from "@/lib/content/registry";
import { toolSchemas, type ToolInput, type ToolName } from "@/lib/schema";
import { measured, type RunLedger } from "./ledger";
import {
  draftContact,
  getAbout,
  getLab,
  getProjects,
  getRoles,
  getSkills,
  type DraftContext,
} from "./tools";

// The tools the model gets, built per request because the ledger is.
//
// `draft_contact` only drafts: it never reaches the network or a recipient. It keeps a message only
// when it is the visitor's own words, checked against the question in `context`. That question is
// not in the tool's input schema, so the model cannot choose what its message is checked against.

function describe(name: ToolName): string {
  const entry = registry.tools.find((candidate) => candidate.name === name);
  if (entry === undefined) throw new Error(`no config entry for tool '${name}'`);
  return entry.description;
}

// One question needs a handful of calls. Every result is sent back to the model with each later step,
// so without a cap a question that makes it repeat calls would multiply what the run costs.
export const MAX_TOOL_CALLS = 12;

export function liveTools(ledger: RunLedger, context: DraftContext): ToolSet {
  let calls = 0;
  const limited =
    <I, O>(run: (input: I) => Promise<O>) =>
    async (input: I): Promise<O> => {
      calls += 1;
      if (calls > MAX_TOOL_CALLS) throw new Error("this run has used all its tool calls");
      return run(input);
    };
  const all = {
    get_about: tool({
      description: describe("get_about"),
      inputSchema: toolSchemas.get_about.input,
      execute: measured("get_about", limited(getAbout), ledger),
    }),
    get_skills: tool({
      description: describe("get_skills"),
      inputSchema: toolSchemas.get_skills.input,
      execute: measured("get_skills", limited(getSkills), ledger),
    }),
    get_projects: tool({
      description: describe("get_projects"),
      inputSchema: toolSchemas.get_projects.input,
      execute: measured("get_projects", limited(getProjects), ledger),
    }),
    get_roles: tool({
      description: describe("get_roles"),
      inputSchema: toolSchemas.get_roles.input,
      execute: measured("get_roles", limited(getRoles), ledger),
    }),
    get_lab: tool({
      description: describe("get_lab"),
      inputSchema: toolSchemas.get_lab.input,
      execute: measured("get_lab", limited(getLab), ledger),
    }),
    draft_contact: tool({
      description: describe("draft_contact"),
      inputSchema: toolSchemas.draft_contact.input,
      execute: measured(
        "draft_contact",
        limited((input: ToolInput<"draft_contact">) => draftContact(input, context)),
        ledger,
      ),
    }),
  } satisfies Partial<Record<ToolName, ToolSet[string]>>;

  const tools: ToolSet = {};
  for (const name of registry.modelTools) {
    if (name in all) tools[name] = all[name as keyof typeof all];
  }
  return tools;
}
