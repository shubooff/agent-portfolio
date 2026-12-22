// Whether a box has content that can only be reached by scrolling it. Such a box takes keyboard
// focus. One with nothing to scroll does not, so it adds no useless tab stop.

export type ScrollBox = {
  readonly clientWidth: number;
  readonly scrollWidth: number;
  readonly clientHeight: number;
  readonly scrollHeight: number;
  readonly overflowX: string;
  readonly overflowY: string;
};

// Some layouts report content one pixel larger than a box it fits exactly.
const SUBPIXEL = 1;

function scrollsOn(overflow: string, client: number, content: number): boolean {
  return (overflow === "auto" || overflow === "scroll") && content - client > SUBPIXEL;
}

export function scrollsByKeyboard(box: ScrollBox): boolean {
  return (
    scrollsOn(box.overflowX, box.clientWidth, box.scrollWidth) ||
    scrollsOn(box.overflowY, box.clientHeight, box.scrollHeight)
  );
}

export function scrollBoxOf(element: Element): ScrollBox {
  const style = getComputedStyle(element);
  return {
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
    overflowX: style.overflowX,
    overflowY: style.overflowY,
  };
}
