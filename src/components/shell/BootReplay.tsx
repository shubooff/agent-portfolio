"use client";

import type { ReactNode } from "react";
import { useRequestBoot } from "@/lib/ui/store";

// The brand as a button that asks for the boot again. The overlay decides whether a replay may run.
export function BootReplay(props: {
  readonly title: string;
  readonly children: ReactNode;
}): ReactNode {
  const requestBoot = useRequestBoot();
  return (
    <button
      className="brand type-mono-uri"
      type="button"
      title={props.title}
      onClick={() => {
        requestBoot();
      }}
    >
      {props.children}
    </button>
  );
}
