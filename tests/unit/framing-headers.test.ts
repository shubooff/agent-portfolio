import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

// Every response says no site may frame it, in the standard header and in the one older browsers
// read. The built app's half is tests/e2e/framing.spec.ts.

async function entries() {
  const headers = await nextConfig.headers?.();
  if (headers === undefined) throw new Error("expected headers()");
  return headers;
}

describe("next.config.ts · no framing", () => {
  it("matches every path with the two framing headers and nosniff", async () => {
    expect((await entries())[0]).toEqual({
      source: "/:path*",
      headers: [
        {
          key: "Content-Security-Policy",
          value: "frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
        },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
      ],
    });
  });

  it("sets these keys in no other entry, so no path is given another value", async () => {
    const keys = ["content-security-policy", "x-frame-options", "x-content-type-options"];
    const later = (await entries()).slice(1).flatMap((entry) => entry.headers);
    expect(later.filter((header) => keys.includes(header.key.toLowerCase()))).toEqual([]);
  });
});
