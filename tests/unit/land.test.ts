import { describe, expect, it } from "vitest";
import { landTimes } from "@/lib/ui/land";

// When each answer card lands, from the times the cards mounted. A burst lands one stagger apart,
// and a later card never waits more than one stagger after it mounted.

const STAGGER = 45;

describe("landTimes", () => {
  it("staggers a burst of cards mounted together by their place", () => {
    expect(landTimes([1000, 1000, 1000], STAGGER)).toEqual([1000, 1045, 1090]);
  });

  it("lands a card that mounts long after the others as it mounts", () => {
    // Two cards of the first block, then one of the second block 800 ms later.
    expect(landTimes([1000, 1000, 1800], STAGGER)).toEqual([1000, 1045, 1800]);
  });

  it("lands a card that mounts just after the one before one stagger after that one landed", () => {
    expect(landTimes([1000, 1010], STAGGER)).toEqual([1000, 1045]);
    expect(landTimes([1000, 1000, 1050], STAGGER)).toEqual([1000, 1045, 1090]);
  });

  it("never makes a late card wait more than one stagger after it mounted", () => {
    const mounts = [0, 300, 600, 900, 1200, 1210];
    landTimes(mounts, STAGGER).forEach((landsAt, index) => {
      expect(landsAt - (mounts[index] ?? 0)).toBeLessThanOrEqual(STAGGER);
      expect(landsAt).toBeGreaterThanOrEqual(mounts[index] ?? 0);
    });
  });
});
