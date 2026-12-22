import type { ReactNode } from "react";
import type { ContactTarget } from "@/lib/contact/endpoint";
import { playableQueries } from "@/lib/content/playable";
import { registry } from "@/lib/content/registry";
import type { DrawerTab } from "@/lib/schema";
import type { ChipView } from "./answer-views";
import { AnswerPane } from "./AnswerPane";
import { ColophonPanel } from "./ColophonPanel";
import { DrawerTabs } from "./DrawerTabs";
import { McpPanel } from "./McpPanel";
import { TracePane } from "./TracePane";
import { WelcomePane } from "./WelcomePane";

// Builds the drawer's panels on the server. DrawerTabs, the island, switches the tabs and opens and
// closes the drawer. Without JavaScript the <noscript> style shows every panel.
export function Drawer(props: { readonly contactTarget: ContactTarget }): ReactNode {
  const { config, about } = registry;
  const { ui } = config;
  const playable = playableQueries();
  const chip = (id: string): ChipView | null => {
    const query = playable.find((entry) => entry.id === id);
    return query === undefined ? null : { id: query.id, label: query.chip };
  };
  const chips = (ids: readonly string[]): ChipView[] =>
    ids.map(chip).filter((entry): entry is ChipView => entry !== null);
  const followUps = Object.fromEntries(playable.map((query) => [query.id, chips(query.followUps)]));
  const panels: Record<DrawerTab, ReactNode> = {
    answer: (
      <AnswerPane
        welcome={<WelcomePane />}
        words={ui.answer}
        suggestions={chips(ui.ask.chips)}
        followUps={followUps}
        contact={ui.contact}
        contactTarget={props.contactTarget}
        contactEmail={about.contact.email}
      />
    ),
    trace: <TracePane words={ui.trace} />,
    mcp: <McpPanel />,
    colophon: <ColophonPanel />,
  };
  return (
    <DrawerTabs
      label={ui.drawer.label}
      tabsLabel={ui.drawer.tabsLabel}
      tabs={ui.drawer.tabs}
      status={ui.drawer.status}
      toggle={ui.drawer.toggle}
      panels={panels}
    />
  );
}
