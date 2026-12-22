import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

// The page at `/` is negotiated by one `beforeFiles` rewrite on the `Accept` header. The Markdown
// route sets its own `Vary: Accept`, so the config sets none.

async function markdownRewrite() {
  const rewrites = await nextConfig.rewrites?.();
  if (rewrites === undefined || Array.isArray(rewrites)) throw new Error("expected phases");
  return rewrites;
}

// Next.js anchors a `has` value as `^<value>$` and tests the header's raw text.
function matches(value: string | undefined, accept: string): boolean {
  return new RegExp(`^${value ?? ""}$`).test(accept);
}

describe("next.config.ts", () => {
  it("rewrites / to /api/markdown before the files, on an Accept naming text/markdown", async () => {
    const { beforeFiles, afterFiles, fallback } = await markdownRewrite();
    expect(beforeFiles).toEqual([
      {
        source: "/",
        destination: "/api/markdown",
        has: [
          {
            type: "header",
            key: "accept",
            value: "(.*)[tT][eE][xX][tT]/[mM][aA][rR][kK][dD][oO][wW][nN](.*)",
          },
        ],
      },
    ]);
    expect(afterFiles).toEqual([{ source: "/favicon.ico", destination: "/icon" }]);
    expect(fallback).toEqual([]);
  });

  it("matches an Accept that names text/markdown, and nothing a browser sends", async () => {
    const value = (await markdownRewrite()).beforeFiles?.[0]?.has?.[0]?.value;
    expect(matches(value, "text/markdown")).toBe(true);
    expect(matches(value, "text/markdown;q=0.1")).toBe(true);
    expect(matches(value, "text/html, text/markdown;q=0.9")).toBe(true);
    // Media types are case-insensitive, and Next.js compiles the value with no flags, so the
    // pattern spells each letter both ways.
    expect(matches(value, "Text/Markdown")).toBe(true);
    expect(matches(value, "TEXT/MARKDOWN;q=0.5")).toBe(true);
    expect(matches(value, "text/html, tExT/mArKdOwN")).toBe(true);
    expect(matches(value, "text/markdowx")).toBe(false);
    expect(matches(value, "*/*")).toBe(false);
    expect(matches(value, "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")).toBe(
      false,
    );
  });

  // A `Vary` from the config does not reach the prerendered page a cache stores, so it would be a
  // false promise. This checks every entry, including patterns that also match `/`.
  it("sets no Vary of its own, on / or any other path", async () => {
    const entries = (await nextConfig.headers?.()) ?? [];
    const vary = entries.filter((entry) =>
      entry.headers.some((header) => header.key.toLowerCase() === "vary"),
    );
    expect(vary).toEqual([]);
  });
});
