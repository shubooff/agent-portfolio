"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { useAnnounce } from "@/lib/ui/store";

// Says `Copied` only once the write has resolved. The Clipboard API can be missing (an insecure
// origin) or refused (a denied permission, a page without focus). A new name on the focused control
// is not a status message a screen reader must read (WCAG 4.1.3), so a copy is also announced
// through the live region.
const SHOWN_MS = 2000;

export function CopyButton(props: {
  readonly text: string;
  readonly label: string;
  readonly done: string;
}): ReactNode {
  const [copied, setCopied] = useState(false);
  const announce = useAnnounce();
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const copy = async (): Promise<void> => {
    if (!("clipboard" in navigator)) return;
    try {
      await navigator.clipboard.writeText(props.text);
    } catch {
      return;
    }
    if (timer.current !== null) window.clearTimeout(timer.current);
    setCopied(true);
    announce(props.done);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setCopied(false);
    }, SHOWN_MS);
  };

  return (
    <button
      className="btn type-label"
      type="button"
      data-copied={copied ? "" : undefined}
      onClick={() => void copy()}
    >
      {copied ? props.done : props.label}
    </button>
  );
}
