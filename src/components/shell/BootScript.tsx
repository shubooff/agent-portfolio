import type { ReactNode } from "react";
import { e2e } from "@/env";
import { bootScript } from "@/lib/boot";
import { STATE_NAMES } from "@/lib/replay/fixture-states";
import { STATE_PRESETS } from "@/lib/replay/state-presets";

// The inline head script that sets attributes on <html> before the first paint, which is why <html>
// has `suppressHydrationWarning`. The test states' names are in it only in a test build.
//
// React writes a script's string child unescaped, except for `<script` and `</script`. This script
// is built only from code and those names, so it needs no raw HTML.
export function BootScript(props: { readonly intro: boolean }): ReactNode {
  const states = e2e ? STATE_NAMES.filter((name) => STATE_PRESETS[name].boot) : null;
  return <script>{bootScript(states, props.intro)}</script>;
}
