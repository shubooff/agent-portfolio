import "server-only";
import { e2e } from "@/env";
import { registry } from "@/lib/content/registry";
import { contactQuery } from "@/lib/replay/contact-query";
import { QUERY_FIXTURES } from "@/lib/replay/state-presets";
import { hasRecording } from "@/lib/replay/trace-file";
import type { Command, FeaturedQuery } from "@/lib/schema";

// Which questions the page may offer. A question without a recorded run would only answer with an
// error, so nothing on the page names it until it is recorded.

function isPlayable(queryId: string): boolean {
  if (queryId === contactQuery(registry.config).id) return true;
  return (e2e && Object.hasOwn(QUERY_FIXTURES, queryId)) || hasRecording(queryId);
}

/** The featured queries that have a run to play, in the config's order. */
export function playableQueries(): readonly FeaturedQuery[] {
  return registry.featured.filter((query) => isPlayable(query.id));
}

/** The commands that can run: all but the replays of a question without a run. */
export function playableCommands(): readonly Command[] {
  return registry.config.commands.filter(
    ({ action }) => action.kind !== "replay" || isPlayable(action.queryId),
  );
}
