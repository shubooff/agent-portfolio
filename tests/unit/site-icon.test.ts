import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Mark } from "@/components/shell/Mark";
import { cssTokens } from "@/lib/og-card";
import { MARK_PATH, MARK_STROKE, MARK_VIEWBOX } from "@/lib/mark";
import { APPLE_ICON_SIZE, ICON_SIZE, iconColours } from "@/lib/site-icon";

// Reads the real generated stylesheet, so a renamed colour token fails here and not in a build.

const css = readFileSync(path.join(import.meta.dirname, "../../src/app/tokens.css"), "utf8");
const tokens = cssTokens(css);

describe("the site icon", () => {
  it("draws the mark in text-primary on bg-canvas, both verbatim from the tokens", () => {
    expect(iconColours(css)).toEqual({
      background: tokens.get("--color-bg-canvas"),
      mark: tokens.get("--color-text-primary"),
    });
  });

  it("uses no signal colour: the icon is not a state of the run", () => {
    const signals = [...tokens].filter(([name]) => name.startsWith("--color-signal-"));
    expect(signals.length).toBeGreaterThan(0);
    const { background, mark } = iconColours(css);
    for (const [, value] of signals) expect([background, mark]).not.toContain(value);
  });

  it("fails on a stylesheet without the colours instead of drawing a default", () => {
    expect(() => iconColours(":root { --color-bg-canvas: x; }")).toThrow(/--color-text-primary/);
  });

  it("is 32 × 32 for the tab and 180 × 180 for the touch icon", () => {
    expect(ICON_SIZE).toEqual({ width: 32, height: 32 });
    expect(APPLE_ICON_SIZE).toEqual({ width: 180, height: 180 });
  });

  it("draws the same path the top bar's mark draws, with the page's stroke width", () => {
    const markup = renderToStaticMarkup(createElement(Mark, { className: "brand__mark" }));
    expect(markup).toContain(`viewBox="${MARK_VIEWBOX}"`);
    expect(markup).toContain(`d="${MARK_PATH}"`);
    const pageCss = readFileSync(
      path.join(import.meta.dirname, "../../src/components/shell/top-bar.css"),
      "utf8",
    );
    expect(pageCss).toMatch(new RegExp(`\\.mark \\{[^}]*stroke-width: ${MARK_STROKE};`));
  });
});
