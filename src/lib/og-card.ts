import type { Registry } from "@/lib/content/build";
import type { Release } from "@/lib/release";

// What the Open Graph image shows and how it is styled. `ImageResponse` draws with Satori, which
// reads no stylesheet and resolves no `var()`, so the values are parsed out of `src/app/tokens.css`
// and no colour or size is typed twice.

// Laid out at 600 × 315 CSS pixels in the page's own type sizes and drawn at twice that, for the
// 1200 × 630 that link previews expect.
export const OG_SCALE = 2;
export const OG_SIZE = { width: 600 * OG_SCALE, height: 315 * OG_SCALE } as const;

export const OG_COLOURS = [
  "bg-canvas",
  "bg-surface",
  "bg-sunken",
  "border-subtle",
  "text-primary",
  "text-muted",
  "text-faint",
] as const;
export const OG_TYPES = [
  "display",
  "label",
  "body",
  "mono-uri",
  "mono-tool",
  "mono-badge",
  "mono-tag",
] as const;
export const OG_LENGTHS = [
  "space-1",
  "space-2",
  "space-3",
  "space-4",
  "space-6",
  "radius-chip",
  "radius-badge",
  "border-hairline",
] as const;

export type OgColour = (typeof OG_COLOURS)[number];
export type OgTypeName = (typeof OG_TYPES)[number];
export type OgLength = (typeof OG_LENGTHS)[number];
export type OgFamily = "Geist" | "Geist Mono";
export type OgWeight = 400 | 500 | 600;

// A type style as Satori takes it: a unitless line height and letter spacing in pixels.
export type OgType = {
  readonly fontFamily: OgFamily;
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly fontWeight: OgWeight;
  readonly letterSpacing: number;
};

export type OgTheme = {
  readonly colour: Readonly<Record<OgColour, string>>;
  readonly type: Readonly<Record<OgTypeName, OgType>>;
  readonly length: Readonly<Record<OgLength, number>>;
};

// Every custom property the stylesheet declares.
export function cssTokens(css: string): ReadonlyMap<string, string> {
  return new Map(
    [...css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map(
      (match) => [match[1] ?? "", (match[2] ?? "").trim()] as const,
    ),
  );
}

function read(tokens: ReadonlyMap<string, string>, name: string): string {
  const value = tokens.get(`--${name}`);
  if (value === undefined) throw new Error(`src/app/tokens.css: no --${name}`);
  return value;
}

function pixels(tokens: ReadonlyMap<string, string>, name: string): number {
  const value = read(tokens, name);
  const match = /^(-?\d+(?:\.\d+)?)px$/.exec(value);
  if (match?.[1] === undefined)
    throw new Error(`src/app/tokens.css: --${name} is not px: ${value}`);
  return Number(match[1]);
}

function family(tokens: ReadonlyMap<string, string>, name: string): OgFamily {
  const value = read(tokens, name);
  if (value === "var(--font-sans)") return "Geist";
  if (value === "var(--font-mono)") return "Geist Mono";
  throw new Error(`src/app/tokens.css: --${name} names no family the image loads: ${value}`);
}

function weight(tokens: ReadonlyMap<string, string>, name: string): OgWeight {
  const value = Number(read(tokens, name));
  if (value === 400 || value === 500 || value === 600) return value;
  throw new Error(`src/app/tokens.css: --${name} is a weight the image does not load: ${value}`);
}

function spacing(tokens: ReadonlyMap<string, string>, name: string, size: number): number {
  const value = read(tokens, name);
  if (value === "0") return 0;
  const match = /^(-?\d*\.?\d+)em$/.exec(value);
  if (match?.[1] === undefined)
    throw new Error(`src/app/tokens.css: --${name} is not em: ${value}`);
  return Number(match[1]) * size;
}

function typeStyle(tokens: ReadonlyMap<string, string>, name: OgTypeName, scale: number): OgType {
  const size = pixels(tokens, `type-${name}-font-size`);
  return {
    fontFamily: family(tokens, `type-${name}-font-family`),
    fontSize: size * scale,
    lineHeight: pixels(tokens, `type-${name}-line-height`) / size,
    fontWeight: weight(tokens, `type-${name}-font-weight`),
    letterSpacing: spacing(tokens, `type-${name}-letter-spacing`, size) * scale,
  };
}

function record<K extends string, V>(keys: readonly K[], value: (key: K) => V): Record<K, V> {
  return Object.fromEntries(keys.map((key) => [key, value(key)])) as Record<K, V>;
}

export function ogTheme(css: string, scale: number = OG_SCALE): OgTheme {
  const tokens = cssTokens(css);
  return {
    colour: record(OG_COLOURS, (name) => read(tokens, `color-${name}`)),
    type: record(OG_TYPES, (name) => typeStyle(tokens, name, scale)),
    length: record(OG_LENGTHS, (name) => pixels(tokens, name) * scale),
  };
}

export type OgCard = {
  readonly uri: string;
  readonly name: string;
  readonly role: string;
  readonly summary: string;
  // The sample tag's word while any content is a sample.
  readonly sample: string | null;
  // The release tag, or the config's word for none. Null while the repository is private.
  readonly version: string | null;
  // `later` is the word beside a tool that is not built yet.
  readonly tools: readonly { readonly name: string; readonly later: string | null }[];
};

export function ogCard(
  registry: Pick<Registry, "config" | "hasSamples">,
  release: Release | null,
): OgCard {
  const { identity, tools, ui } = registry.config;
  return {
    uri: identity.uri,
    name: identity.name,
    role: identity.role,
    summary: identity.summary,
    sample: registry.hasSamples ? ui.resume.sample : null,
    version: release?.version ?? null,
    tools: tools.map((tool) => ({
      name: tool.name,
      later: tool.status === "later" ? ui.mcp.exposure.later : null,
    })),
  };
}

// Geist's TTF files from the `geist` package, because Satori cannot read the WOFF2 files that
// `next/font` serves to the page.
export const OG_FONT_FILES: Readonly<Record<OgFamily, Readonly<Record<OgWeight, string>>>> = {
  Geist: {
    400: "geist-sans/Geist-Regular.ttf",
    500: "geist-sans/Geist-Medium.ttf",
    600: "geist-sans/Geist-SemiBold.ttf",
  },
  "Geist Mono": {
    400: "geist-mono/GeistMono-Regular.ttf",
    500: "geist-mono/GeistMono-Medium.ttf",
    600: "geist-mono/GeistMono-SemiBold.ttf",
  },
};

// Removes kerning from a font. Satori lays words out by unkerned widths but draws them kerned, so a
// word that kerns tighter ends short of its slot and the space after it looks too wide. It has no
// `font-kerning`, so the `kern` tags are renamed to `xkrn`, which no shaper looks up.
const KERN = "kern";
const KERN_OFF = "xkrn";

export function withoutKerning(font: Uint8Array): ArrayBuffer {
  const bytes = new Uint8Array(font);
  const view = new DataView(bytes.buffer);
  const tagAt = (at: number): string => String.fromCharCode(...bytes.subarray(at, at + 4));
  const rename = (at: number): void => {
    for (let i = 0; i < 4; i++) view.setUint8(at + i, KERN_OFF.charCodeAt(i));
  };
  const version = view.getUint32(0);
  if (version !== 0x00010000 && tagAt(0) !== "true" && tagAt(0) !== "OTTO")
    throw new Error(`withoutKerning: not a single TrueType or OpenType font (${tagAt(0)})`);
  const tables = view.getUint16(4);
  for (let i = 0; i < tables; i++) {
    const record = 12 + 16 * i;
    const tag = tagAt(record);
    if (tag === KERN) rename(record);
    if (tag !== "GPOS") continue;
    const gpos = view.getUint32(record + 8);
    const featureList = gpos + view.getUint16(gpos + 6);
    const features = view.getUint16(featureList);
    for (let f = 0; f < features; f++) {
      const featureRecord = featureList + 2 + 6 * f;
      if (tagAt(featureRecord) === KERN) rename(featureRecord);
    }
  }
  return bytes.buffer;
}

export type OgFace = { readonly family: OgFamily; readonly weight: OgWeight };

// The faces the theme's type styles use, each once.
export function ogFaces(theme: OgTheme): readonly OgFace[] {
  return OG_TYPES.reduce<readonly OgFace[]>((faces, name) => {
    const { fontFamily, fontWeight } = theme.type[name];
    return faces.some((face) => face.family === fontFamily && face.weight === fontWeight)
      ? faces
      : [...faces, { family: fontFamily, weight: fontWeight }];
  }, []);
}
