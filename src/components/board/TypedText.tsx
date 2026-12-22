import type { ReactNode } from "react";

// Text that types itself out. While it types, the visible part is hidden from assistive technology
// and the whole text is available at once, so nothing is read out a keystroke at a time.
//
// `reserve` lays out the untyped rest unseen, so nothing around the text moves while it types.
export function TypedText(props: {
  readonly text: string;
  readonly shown: string;
  readonly reserve?: boolean;
}): ReactNode {
  const { text, shown } = props;
  if (shown === text) return text;
  const rest = props.reserve === true && text.startsWith(shown) ? text.slice(shown.length) : "";
  return (
    <>
      <span aria-hidden="true" data-part="typed">
        {shown}
      </span>
      {rest.length === 0 ? null : (
        <span aria-hidden="true" data-part="untyped">
          {rest}
        </span>
      )}
      <span className="sr-only">{text}</span>
    </>
  );
}
