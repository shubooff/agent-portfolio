"use client";

import type { ReactNode } from "react";
import type { ContextCard } from "@/lib/schema";
import { useContextCard } from "@/lib/run/store";
import { ContextCardView } from "./card-views";

export function ContextCardState(props: { readonly card: ContextCard }): ReactNode {
  const view = useContextCard(props.card.id);
  return <ContextCardView card={props.card} view={view} />;
}
