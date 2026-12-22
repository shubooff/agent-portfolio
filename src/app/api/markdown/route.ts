import { markdownView } from "@/lib/content/machine-text";
import { registry } from "@/lib/content/registry";

// The Markdown view of `/`. `next.config.ts` rewrites `/` here when the request's `Accept` names
// `text/markdown`.
//
// `Vary: Accept` keeps a shared cache from handing this body to a browser. Vercel's cache already
// keys on `Accept`. The HTML of `/` cannot carry the same header, so off Vercel a cache may hand
// the HTML to a Markdown request, which is harmless.
export const dynamic = "force-static";

export function GET(): Response {
  return new Response(markdownView(registry), {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      Vary: "Accept",
      "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
