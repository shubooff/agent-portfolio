import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { registry } from "@/lib/content/registry";
import { MARK_PATH, MARK_STROKE, MARK_VIEWBOX } from "@/lib/mark";
import { OG_FONT_FILES, OG_SIZE, ogCard, ogFaces, ogTheme, withoutKerning } from "@/lib/og-card";
import { currentRelease } from "@/lib/release";

// The Open Graph image, generated at build time from the config and the tokens.

const { identity } = registry.config;

export const alt = `${identity.name}, ${identity.role}: ${identity.uri}`;
export const size = OG_SIZE;
export const contentType = "image/png";

const theme = ogTheme(await readFile(join(process.cwd(), "src/app/tokens.css"), "utf8"));
const fonts = await Promise.all(
  ogFaces(theme).map(async (face) => ({
    name: face.family,
    weight: face.weight,
    style: "normal" as const,
    // Without kerning, so Satori draws each word in the slot it laid out for it.
    data: withoutKerning(
      await readFile(
        join(
          process.cwd(),
          "node_modules/geist/dist/fonts",
          OG_FONT_FILES[face.family][face.weight],
        ),
      ),
    ),
  })),
);

export default function Image(): ImageResponse {
  const card = ogCard(registry, currentRelease(registry.config.repository));
  const { colour, type, length } = theme;
  const badge = {
    ...type["mono-badge"],
    textTransform: "uppercase" as const,
    padding: `${length["space-1"]}px ${length["space-2"]}px`,
    borderRadius: length["radius-badge"],
  };
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: length["space-6"],
        background: colour["bg-canvas"],
        color: colour["text-primary"],
        fontFamily: "Geist",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: length["space-3"] }}>
        <svg width={length["space-4"]} height={length["space-4"]} viewBox={MARK_VIEWBOX}>
          <path
            d={MARK_PATH}
            fill="none"
            stroke={colour["text-primary"]}
            strokeWidth={MARK_STROKE}
            strokeLinecap="square"
            strokeLinejoin="miter"
          />
        </svg>
        <div style={{ display: "flex", ...type["mono-uri"], color: colour["text-muted"] }}>
          {card.uri}
        </div>
        <div style={{ display: "flex", flexGrow: 1 }} />
        {card.sample === null ? null : (
          <div
            style={{
              display: "flex",
              ...badge,
              background: colour["bg-sunken"],
              color: colour["text-muted"],
            }}
          >
            {card.sample}
          </div>
        )}
        {card.version === null ? null : (
          <div
            style={{
              display: "flex",
              ...badge,
              border: `${length["border-hairline"]}px solid ${colour["border-subtle"]}`,
              color: colour["text-muted"],
            }}
          >
            {card.version}
          </div>
        )}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: length["space-2"] }}>
        <div style={{ display: "flex", ...type.display }}>{card.name}</div>
        <div style={{ display: "flex", ...type.label, color: colour["text-muted"] }}>
          {card.role}
        </div>
        <div
          style={{
            display: "flex",
            ...type.body,
            color: colour["text-muted"],
            marginTop: length["space-2"],
          }}
        >
          {card.summary}
        </div>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: length["space-2"] }}>
        {card.tools.map((tool) => (
          <div
            key={tool.name}
            style={{
              display: "flex",
              alignItems: "center",
              gap: length["space-2"],
              padding: `${length["space-1"]}px ${length["space-3"]}px`,
              border: `${length["border-hairline"]}px solid ${colour["border-subtle"]}`,
              borderRadius: length["radius-chip"],
              background: colour["bg-surface"],
              ...type["mono-tool"],
              color: tool.later === null ? colour["text-primary"] : colour["text-faint"],
            }}
          >
            {tool.name}
            {tool.later === null ? null : (
              <span style={{ ...type["mono-tag"], color: colour["text-faint"] }}>{tool.later}</span>
            )}
          </div>
        ))}
      </div>
    </div>,
    {
      ...size,
      fonts,
    },
  );
}
