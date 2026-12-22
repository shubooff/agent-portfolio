import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TypedText } from "@/components/board/TypedText";

// The answer line keeps its whole text's room while it types, so the open drawer does not grow
// under the reader.

const html = (text: string, shown: string, reserve = false): string =>
  renderToStaticMarkup(createElement(TypedText, { text, shown, reserve }));

describe("TypedText", () => {
  it("is the plain text once typed, reserving or not", () => {
    expect(html("He leads teams.", "He leads teams.")).toBe("He leads teams.");
    expect(html("He leads teams.", "He leads teams.", true)).toBe("He leads teams.");
  });

  it("shows the typed part, and the whole text to assistive technology only", () => {
    expect(html("He leads teams.", "He le")).toBe(
      '<span aria-hidden="true" data-part="typed">He le</span><span class="sr-only">He leads teams.</span>',
    );
  });

  it("lays the rest out unseen behind the typed part when it reserves", () => {
    expect(html("He leads teams.", "He le", true)).toBe(
      '<span aria-hidden="true" data-part="typed">He le</span>' +
        '<span aria-hidden="true" data-part="untyped">ads teams.</span>' +
        '<span class="sr-only">He leads teams.</span>',
    );
    expect(html("He leads teams.", "", true)).toContain(
      '<span aria-hidden="true" data-part="untyped">He leads teams.</span>',
    );
  });

  it("reserves nothing for a shown part that is not the text's start", () => {
    expect(html("He leads teams.", "She", true)).not.toContain("untyped");
  });
});
