import { describe, expect, it } from "vitest";
import { personKeywords } from "@/lib/person-keywords";
import { AgentConfigSchema } from "@/lib/schema";
import config from "../sample-site/agent.config";

const she = { subject: "she", object: "her", possessive: "her" };

describe("personKeywords()", () => {
  it.each([
    ["a repeated pronoun", "Ada Lovelace", ["ada", "lovelace"]],
    ["an apostrophe", "Ada O'Brien", ["ada", "brien"]],
    ["a hyphen", "Jean-Luc Moreau", ["jean", "luc", "moreau"]],
    ["an initial", "Ada R. Smith", ["ada", "smith"]],
    ["a name that is already a keyword", "Ada Work", ["ada", "work"]],
    ["an accent", "José Peña", ["josé", "peña"]],
  ])("gives a valid config for %s", (_, name, expected) => {
    const topicKeywords = personKeywords({ name, pronouns: she }, ["work", "project"]);
    expect(topicKeywords).toEqual([...new Set([...expected, "she", "her", "work", "project"])]);
    const parsed = AgentConfigSchema.safeParse({
      ...config,
      gate: { ...config.gate, topicKeywords },
    });
    expect(parsed.error?.issues ?? []).toEqual([]);
  });
});
