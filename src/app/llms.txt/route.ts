import { siteOrigin } from "@/env";
import { llmsTxt } from "@/lib/content/machine-text";
import { registry } from "@/lib/content/registry";

// `/llms.txt`, generated at build time. It names no host or endpoint the build does not have.
export const dynamic = "force-static";

export function GET(): Response {
  const body = llmsTxt(registry, { origin: siteOrigin() });
  return new Response(body, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
