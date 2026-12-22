import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import agentConfig from "../sample-site/agent.config";
import {
  OG_COLOURS,
  OG_FONT_FILES,
  OG_LENGTHS,
  OG_SCALE,
  OG_SIZE,
  OG_TYPES,
  cssTokens,
  ogCard,
  ogFaces,
  ogTheme,
  withoutKerning,
} from "@/lib/og-card";

// The Open Graph image reads its colours, type and lengths from the generated src/app/tokens.css.
// These tests parse the real stylesheet, so a renamed token or a changed unit fails here.

const css = readFileSync(path.join(import.meta.dirname, "../../src/app/tokens.css"), "utf8");
const tokens = cssTokens(css);

function token(name: string): string {
  const value = tokens.get(`--${name}`);
  if (value === undefined) throw new Error(`no --${name}`);
  return value;
}

describe("ogTheme", () => {
  const theme = ogTheme(css);

  it("is 1200 × 630, a 600 × 315 card drawn at two device pixels per CSS pixel", () => {
    expect(OG_SCALE).toBe(2);
    expect(OG_SIZE).toEqual({ width: 1200, height: 630 });
  });

  it("takes every colour verbatim from the colour tokens", () => {
    for (const name of OG_COLOURS) expect(theme.colour[name]).toBe(token(`color-${name}`));
  });

  it("scales every length and type size by OG_SCALE and keeps the line height's ratio", () => {
    for (const name of OG_LENGTHS) {
      expect(theme.length[name]).toBe(Number.parseFloat(token(name)) * OG_SCALE);
    }
    for (const name of OG_TYPES) {
      const size = Number.parseFloat(token(`type-${name}-font-size`));
      const line = Number.parseFloat(token(`type-${name}-line-height`));
      expect(theme.type[name].fontSize).toBe(size * OG_SCALE);
      expect(theme.type[name].lineHeight).toBeCloseTo(line / size);
      expect(theme.type[name].fontWeight).toBe(Number(token(`type-${name}-font-weight`)));
    }
  });

  it("maps the sans and mono families to the Geist faces it loads, each face once", () => {
    expect(theme.type.display.fontFamily).toBe("Geist");
    expect(theme.type["mono-uri"].fontFamily).toBe("Geist Mono");
    const faces = ogFaces(theme).map((face) => `${face.family} ${face.weight}`);
    expect(new Set(faces).size).toBe(faces.length);
    for (const name of OG_TYPES) {
      expect(faces).toContain(`${theme.type[name].fontFamily} ${theme.type[name].fontWeight}`);
    }
  });

  it("fails by name when a token is missing or has another unit", () => {
    expect(() => ogTheme(css.replace(/--color-bg-canvas\s*:/, "--color-bg-elsewhere:"))).toThrow(
      "--color-bg-canvas",
    );
    expect(() => ogTheme(css.replace(/--space-2\s*:\s*[^;]+;/, "--space-2: 1rem;"))).toThrow(
      "--space-2 is not px",
    );
  });
});

describe("ogCard", () => {
  it("shows the identity, the sample word while content is a sample, and the tools in order", () => {
    const card = ogCard(
      { config: agentConfig, hasSamples: true },
      { version: "v1.0.0", repository: "https://github.com/example/site" },
    );
    expect(card).toMatchObject({
      uri: agentConfig.identity.uri,
      name: agentConfig.identity.name,
      role: agentConfig.identity.role,
      summary: agentConfig.identity.summary,
      sample: agentConfig.ui.resume.sample,
      version: "v1.0.0",
    });
    expect(card.tools.map((tool) => tool.name)).toEqual(agentConfig.tools.map((tool) => tool.name));
    for (const [index, tool] of agentConfig.tools.entries()) {
      expect(card.tools[index]?.later).toBe(
        tool.status === "later" ? agentConfig.ui.mcp.exposure.later : null,
      );
    }
  });

  it("drops the sample word once nothing is a sample, and shows the version", () => {
    const card = ogCard(
      { config: agentConfig, hasSamples: false },
      { version: "v1.0.0", repository: "https://github.com/example/site" },
    );
    expect(card.sample).toBeNull();
    expect(card.version).toBe("v1.0.0");
  });

  it("shows no version while the repository is private: there is no release", () => {
    expect(ogCard({ config: agentConfig, hasSamples: false }, null).version).toBeNull();
  });
});

// Satori lays each word out at its unkerned width and draws it kerned, so the faces it is given
// must carry no kerning. These tests read the real Geist files.
describe("withoutKerning", () => {
  const fonts = path.join(import.meta.dirname, "../../node_modules/geist/dist/fonts");
  const face = (file: string): Uint8Array => new Uint8Array(readFileSync(path.join(fonts, file)));

  // The table tags of the sfnt directory, and the feature tags of its GPOS feature list.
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

  it("leaves no kern feature in any face the image registers, and keeps mark positioning", () => {
    const theme = ogTheme(css);
    for (const { family, weight } of ogFaces(theme)) {
      const original = face(OG_FONT_FILES[family][weight]);
      const after = tags(new Uint8Array(withoutKerning(original)));
      expect(after.gpos).not.toContain("kern");
      expect(after.tables).not.toContain("kern");
      expect(after.gpos.filter((tag) => tag !== "xkrn")).toEqual(
        tags(original).gpos.filter((tag) => tag !== "kern"),
      );
    }
  });

  it("renames only the kern feature's tag in Geist, and leaves the input as it was", () => {
    const original = face(OG_FONT_FILES.Geist[400]);
    const copy = original.slice();
    const before = tags(original).gpos;
    expect(before).toContain("kern");
    const after = new Uint8Array(withoutKerning(original));
    expect(original).toEqual(copy);
    expect(after.length).toBe(original.length);
    const changed = after.reduce((count, byte, i) => count + (byte === original[i] ? 0 : 1), 0);
    expect(changed).toBeGreaterThan(0);
    expect(changed).toBeLessThanOrEqual(4 * before.filter((tag) => tag === "kern").length);
    expect(tags(after).gpos).toEqual(before.map((tag) => (tag === "kern" ? "xkrn" : tag)));
  });

  it("changes nothing in Geist Mono, which has no kerning", () => {
    const original = face(OG_FONT_FILES["Geist Mono"][400]);
    expect(tags(original).gpos).not.toContain("kern");
    expect(new Uint8Array(withoutKerning(original))).toEqual(original);
  });

  it("renames a legacy kern table, and refuses bytes that are not one font", () => {
    // A directory of one table record, `kern`, and no table data: enough for the renaming.
    const font = new Uint8Array(28);
    const view = new DataView(font.buffer);
    view.setUint32(0, 0x00010000);
    view.setUint16(4, 1);
    font.set(
      [..."kern"].map((c) => c.charCodeAt(0)),
      12,
    );
    expect(tags(new Uint8Array(withoutKerning(font))).tables).toEqual(["xkrn"]);
    expect(() => withoutKerning(new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0, 0, 0, 0]))).toThrow(
      "not a single TrueType or OpenType font",
    );
  });
});
