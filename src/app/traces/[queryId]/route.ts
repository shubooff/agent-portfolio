import { registry } from "@/lib/content/registry";
import { traceProblems } from "@/lib/content/traces";
import { readRecordedTrace, recordedQueryIds } from "@/lib/replay/trace-file";

// A featured query's recorded run, prerendered as one static file, so a trace is fetched only when
// its query plays. A query without a recording is a 404, which the player shows as an error. The
// contact query has no file: it plays a scripted run instead.

export const dynamicParams = false;

export async function generateStaticParams(): Promise<{ queryId: string }[]> {
  const ids = await recordedQueryIds(registry.featured.map((query) => query.id));
  return ids.map((queryId) => ({ queryId }));
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ queryId: string }> },
): Promise<Response> {
  const { queryId } = await context.params;
  const trace = await readRecordedTrace(queryId);
  if (trace === null) return new Response(null, { status: 404 });
  // This runs while the site builds. A recording that no longer matches the content must not reach a
  // visitor, because it would show answers about somebody else's work, or about work since removed.
  const problems = traceProblems(trace, registry);
  if (problems.length > 0) {
    throw new Error(
      `traces/${queryId}.json does not match your content. Record it again with ` +
        `\`pnpm trace:record ${queryId}\`, or delete the file.\n${problems.join("\n")}`,
    );
  }
  return Response.json(trace, { headers: { "X-Content-Type-Options": "nosniff" } });
}
