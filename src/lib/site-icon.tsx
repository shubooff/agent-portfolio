import { ImageResponse } from "next/og";
import { MARK_PATH, MARK_STROKE, MARK_VIEWBOX } from "@/lib/mark";
import { cssTokens } from "@/lib/og-card";

// The site icon: the mark as the top bar draws it. `ImageResponse` resolves no `var()`, so the two
// colours are read from `src/app/tokens.css`.

// The browser's icon, and the touch icon iOS asks for.
export const ICON_SIZE = { width: 32, height: 32 } as const;
export const APPLE_ICON_SIZE = { width: 180, height: 180 } as const;

export type IconColours = { readonly background: string; readonly mark: string };

export function iconColours(css: string): IconColours {
  const tokens = cssTokens(css);
  const read = (name: string): string => {
    const value = tokens.get(`--${name}`);
    if (value === undefined) throw new Error(`src/app/tokens.css: no --${name}`);
    return value;
  };
  return { background: read("color-bg-canvas"), mark: read("color-text-primary") };
}

export function siteIcon(
  size: { readonly width: number; readonly height: number },
  colours: IconColours,
): ImageResponse {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        background: colours.background,
      }}
    >
      <svg width={size.width} height={size.height} viewBox={MARK_VIEWBOX}>
        <path
          d={MARK_PATH}
          fill="none"
          stroke={colours.mark}
          strokeWidth={MARK_STROKE}
          strokeLinecap="square"
          strokeLinejoin="miter"
        />
      </svg>
    </div>,
    { width: size.width, height: size.height },
  );
}
