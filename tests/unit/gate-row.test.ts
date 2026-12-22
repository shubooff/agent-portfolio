import { describe, expect, it } from "vitest";
import { checkRowStyle, gateStyle, verdictStyle } from "@/components/board/card-views";
import { registry } from "@/lib/content/registry";

// The gate's check row tells board.css how many checks it holds and how many characters their
// labels are, so the row's gaps can narrow by what the chips overflow. tests/e2e/gate-row.spec.ts
// measures the row itself in the browser.

describe("checkRowStyle", () => {
  it("counts the config's checks and their labels' characters", () => {
    const { checks } = registry.config.gate;
    expect(checkRowStyle(checks)).toEqual({
      "--check-count": checks.length,
      "--check-chars": checks.map((check) => check.label).join("").length,
    });
    // length, injection, on topic, personal data.
    expect(checkRowStyle(checks)).toEqual({ "--check-count": 4, "--check-chars": 36 });
  });

  it("counts a character outside the basic plane once, as it is drawn", () => {
    expect(
      checkRowStyle([
        { name: "length", label: "ab" },
        { name: "injection", label: "\u{1F600}" },
      ]),
    ).toEqual({ "--check-count": 2, "--check-chars": 3 });
  });
});

// The verdict reads the row's counts and the label's characters from the gate, and its own two
// lengths, to work out where it shows its short form.
describe("gateStyle and verdictStyle", () => {
  it("add the label's characters to the row's counts", () => {
    const { label, checks } = registry.config.gate;
    expect(gateStyle({ label, checks })).toEqual({
      ...checkRowStyle(checks),
      "--label-chars": [...label].length,
    });
  });

  it("count the whole verdict and its short form", () => {
    expect(verdictStyle({ verdict: "refused · personal-data", short: "refused" })).toEqual({
      "--verdict-chars": 23,
      "--verdict-short-chars": 7,
    });
    expect(verdictStyle({ verdict: "armed", short: "armed" })).toEqual({
      "--verdict-chars": 5,
      "--verdict-short-chars": 5,
    });
  });
});
