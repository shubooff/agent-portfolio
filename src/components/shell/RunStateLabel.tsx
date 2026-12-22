"use client";

import type { ReactNode } from "react";
import type { RunLabel } from "@/lib/run/selectors";
import { useRunStateLabel } from "@/lib/run/store";
import { ErrorIcon } from "./ErrorIcon";

export function RunStateLabel(): ReactNode {
  return <RunStateView label={useRunStateLabel()} />;
}

// The markup for one label, which `/e2e/states` also renders.
export function RunStateView(props: { readonly label: RunLabel }): ReactNode {
  const { label } = props;
  return (
    <span className="state type-mono-badge" data-part="run-state" data-s={label.s}>
      <i />
      {label.s === "error" ? <ErrorIcon /> : null}
      <span className="state__t">{label.text}</span>
    </span>
  );
}
