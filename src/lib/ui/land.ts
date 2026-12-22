import { tokens } from "@/lib/motion/tokens";

// An answer card's landing. It runs once, through the Web Animations API, when the card mounts. A
// CSS animation would replay each time the pane is shown again.

export const CARD_LAND: readonly Keyframe[] = [
  { opacity: 0, transform: "translateY(6px)" },
  { opacity: 1, transform: "none" },
];

export const CARD_LAND_TIMING = {
  id: "card-land",
  duration: tokens.duration["card-land"],
  easing: tokens.easing.standard,
  fill: "backwards",
} as const satisfies KeyframeAnimationOptions;

// When each card lands, given the times they mounted, in order. A card lands when it mounts, but at
// least one stagger after the card before it.
export function landTimes(mounts: readonly number[], stagger: number): readonly number[] {
  const lands: number[] = [];
  for (const mounted of mounts) {
    const previous = lands.at(-1);
    lands.push(previous === undefined ? mounted : Math.max(mounted, previous + stagger));
  }
  return lands;
}
