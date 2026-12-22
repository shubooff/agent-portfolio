import type { ReactNode } from "react";
import { Board } from "@/components/board/Board";
import { FixtureRunner } from "@/components/replay/FixtureRunner";
import { RunPlayer } from "@/components/replay/RunPlayer";
import { BootOverlay } from "@/components/shell/BootOverlay";
import { JsonLd } from "@/components/shell/JsonLd";
import { TopBar } from "@/components/shell/TopBar";
import { TraceMetaProvider } from "@/components/shell/trace-meta";
import { e2e, siteOrigin } from "@/env";
import { bootLines } from "@/lib/boot";
import { profilePage } from "@/lib/content/json-ld";
import { registry } from "@/lib/content/registry";
import { currentRelease } from "@/lib/release";
import { contactSequence } from "@/lib/replay/contact-sequence";
import { QUERY_FIXTURES, STATE_PRESETS } from "@/lib/replay/state-presets";
import { StageProvider } from "@/lib/replay/stage-store";
import { RunStoreProvider } from "@/lib/run/store";
import { UiStoreProvider } from "@/lib/ui/store";

// A static page, complete without JavaScript. The stores are created once around the
// server-rendered regions, and the islands inside read them.
export const dynamic = "error";

export default async function Page(): Promise<ReactNode> {
  const { model, tools, contextCards, identity, repository, ui } = registry.config;
  // The scripted contact run, built here because its input gate reads the content on the server.
  const contactRun = await contactSequence(registry.config);
  return (
    <>
      <JsonLd data={profilePage(registry, siteOrigin())} />
      <RunStoreProvider config={{ model, tools, contextCards }}>
        <UiStoreProvider>
          <TraceMetaProvider>
            <StageProvider>
              {/* A query plays its recording. In a test build, a query that has a fixture plays
                  the fixture instead. */}
              <RunPlayer queryFixtures={e2e ? QUERY_FIXTURES : null} contactRun={contactRun}>
                <TopBar />
                <Board stateRoute={e2e} />
                {/* Rendered hidden and empty. The head script and the island show it. */}
                <BootOverlay
                  uri={identity.uri}
                  lines={bootLines(registry, currentRelease(repository))}
                  skipKey={ui.boot.skipKey}
                  skipTap={ui.boot.skipTap}
                />
                {/* The presets name the test fixtures, so they are passed only in a test build. */}
                <FixtureRunner presets={e2e ? STATE_PRESETS : null} />
              </RunPlayer>
            </StageProvider>
          </TraceMetaProvider>
        </UiStoreProvider>
      </RunStoreProvider>
    </>
  );
}
