import { e2e } from "@/env";
import { readFixture } from "@/lib/replay/fixture-file";

// Serves test fixtures to the state route. The file is read from disk at request time, because
// importing a fixture would ship it in a bundle. A build without `NEXT_PUBLIC_E2E=1` answers 404.
export const dynamic = "force-dynamic";

function json(body: unknown, status: number): Response {
  return Response.json(body, { status });
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ name: string }> },
): Promise<Response> {
  if (!e2e) return new Response(null, { status: 404 });

  const { name } = await context.params;
  const file = await readFixture(name);
  switch (file.kind) {
    case "bad-name":
      return json({ error: "not a fixture name" }, 400);
    case "missing":
      return json({ error: `no such fixture '${name}'` }, 404);
    // A file that exists but is not a trace is a 422, so a malformed fixture does not look like a
    // missing one or like an error of the app.
    case "not-json":
      return json({ error: `fixture '${name}' is not valid JSON` }, 422);
    case "not-a-trace":
      return json({ error: `fixture '${name}' is not a valid trace` }, 422);
    case "ok":
      return json(file.trace, 200);
  }
}
