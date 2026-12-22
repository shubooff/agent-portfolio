import { describe, expect, it, vi } from "vitest";
import { OG_FONT_FILES, ogFaces, ogTheme } from "@/lib/og-card";
import { readFileSync } from "node:fs";
import path from "node:path";

// Imports the real `src/app/opengraph-image.tsx` with `ImageResponse` replaced by a recorder, so
// the test fails if the route registers a face without `withoutKerning`.

const given = vi.hoisted(() => [] as { fonts?: readonly { name: string; data: ArrayBuffer }[] }[]);

vi.mock("next/og", () => ({
  ImageResponse: class {
    constructor(_element: unknown, options: (typeof given)[number]) {
      given.push(options);
    }
  },
}));

// The feature tags of a face's GPOS feature list, and its table tags.
function tags(font: Uint8Array): { tables: string[]; gpos: string[] } {
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength);
  const tag = (at: number): string => String.fromCharCode(...font.subarray(at, at + 4));
  const tables: string[] = [];
  const gpos: string[] = [];
  for (let i = 0; i < view.getUint16(4); i++) {
    const record = 12 + 16 * i;
    tables.push(tag(record));
    if (tag(record) !== "GPOS") continue;
    const start = view.getUint32(record + 8);
    const list = start + view.getUint16(start + 6);
    for (let f = 0; f < view.getUint16(list); f++) gpos.push(tag(list + 2 + 6 * f));
  }
  return { tables, gpos };
}

describe("the Open Graph route's faces", () => {
  it("hands Satori every face the image uses, none with kerning", async () => {
    const route = await import("@/app/opengraph-image");
    route.default();
    const fonts = given.at(-1)?.fonts ?? [];
    const css = readFileSync(path.join(import.meta.dirname, "../../src/app/tokens.css"), "utf8");
    const faces = ogFaces(ogTheme(css));
    expect(fonts).toHaveLength(faces.length);
    for (const font of fonts) {
      const found = tags(new Uint8Array(font.data));
      expect(found.gpos, font.name).not.toContain("kern");
      expect(found.tables, font.name).not.toContain("kern");
    }
    // Geist itself has kerning, so a face passed through unwrapped would fail above.
    const geist = readFileSync(
      path.join(
        import.meta.dirname,
        "../../node_modules/geist/dist/fonts",
        OG_FONT_FILES.Geist[400],
      ),
    );
    expect(tags(new Uint8Array(geist)).gpos).toContain("kern");
    expect(fonts.map((font) => font.name)).toContain("Geist");
  });
});
