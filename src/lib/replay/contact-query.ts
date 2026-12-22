import type { AgentConfig, FeaturedQuery } from "@/lib/schema";

// Kept apart from `contact-sequence.ts`, which is server-only, so that `pnpm trace:record` can load
// it under plain Node.

/** The contact chip's query: the featured query the `draft_contact` tool names in the config. */
export function contactQuery(config: AgentConfig): FeaturedQuery {
  const id = config.tools.find((tool) => tool.name === "draft_contact")?.query ?? null;
  const query = config.featuredQueries.find((candidate) => candidate.id === id);
  if (query === undefined) throw new Error("the config names no featured query for draft_contact");
  return query;
}
