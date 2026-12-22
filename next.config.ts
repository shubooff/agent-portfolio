import type { NextConfig } from "next";

// Markdown content negotiation on `/`. The rewrite is `beforeFiles` because an `afterFiles` one is
// tried only after the prerendered `/` has been served. Media types are case-insensitive but
// Next.js matches this value case-sensitively, so each letter is a class of both cases. `q` values
// are not read.
const MARKDOWN_ACCEPT = {
  type: "header",
  key: "accept",
  value: "(.*)[tT][eE][xX][tT]/[mM][aA][rR][kK][dD][oO][wW][nN](.*)",
} as const;

// No site may frame a page of this one: the contact draft has a button that acts outside the page.
// `X-Frame-Options` is for browsers that predate `frame-ancestors`. This is not a full content
// security policy.
const SECURITY_HEADERS = [
  {
    key: "Content-Security-Policy",
    value: "frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
  },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
] as const;

const nextConfig: NextConfig = {
  reactCompiler: true,
  // `next dev` would otherwise write an AGENTS.md into the repository on every start.
  agentRules: false,
  experimental: { agentUpgrade: false },
  // A build for the browser tests shows the tests' own copy of the sample site.
  turbopack: {
    resolveAlias:
      process.env.NEXT_PUBLIC_E2E === "1"
        ? { "@/lib/content/site": "./tests/sample-site/site.ts" }
        : {},
  },
  typedRoutes: true,
  async rewrites() {
    return {
      beforeFiles: [{ source: "/", destination: "/api/markdown", has: [MARKDOWN_ACCEPT] }],
      // A client that reads no `<link rel="icon">` asks for `/favicon.ico`, which gets the
      // generated icon.
      afterFiles: [{ source: "/favicon.ico", destination: "/icon" }],
      fallback: [],
    };
  },
  // No entry sets `Vary`: `/api/markdown` sends `Vary: Accept` itself, Vercel's CDN keys on
  // `Accept` by default, and browsers must revalidate the HTML.
  async headers() {
    return [{ source: "/:path*", headers: [...SECURITY_HEADERS] }];
  },
};

export default nextConfig;
