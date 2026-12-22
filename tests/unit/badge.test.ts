import { describe, expect, it } from "vitest";
import { badgeText, traceMetaOf } from "@/components/shell/trace-meta";
import { fixture } from "./helpers/runs";

describe("the REPLAY badge's words", () => {
  const word = "REPLAY";

  it("before any run, and while no envelope is known: the config's word alone", () => {
    expect(badgeText(word, null, null)).toBe("REPLAY");
    expect(badgeText(word, null, { kind: "sample" })).toBe("REPLAY");
    expect(badgeText(word, "replay", null)).toBe("REPLAY");
  });

  it("names what is playing", () => {
    expect(badgeText(word, "replay", { kind: "recorded", recordedAt: "2026-12-03" })).toBe(
      "REPLAY · recorded 2026-12-03",
    );
    expect(badgeText(word, "replay", { kind: "sample" })).toBe("REPLAY · sample run");
    expect(badgeText(word, "replay", { kind: "scripted" })).toBe("REPLAY · scripted");
    expect(badgeText(word, "replay", { kind: "fixture", name: "fit-run" })).toBe(
      "REPLAY · fixture fit-run",
    );
    expect(badgeText(word, "live", null)).toBe("LIVE");
  });

  it("a hand-written trace never claims a date; a fixture names itself", () => {
    const trace = fixture("fit-run");
    expect(traceMetaOf(trace)).toEqual({ kind: "sample" });
    expect(traceMetaOf({ ...trace, sample: false })).toEqual({
      kind: "recorded",
      recordedAt: trace.recordedAt,
    });
    expect(traceMetaOf(trace, "fit-run")).toEqual({ kind: "fixture", name: "fit-run" });
  });
});
