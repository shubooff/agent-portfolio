import Link from "next/link";
import type { ReactNode } from "react";
import { registry } from "@/lib/content/registry";
import { currentRelease } from "@/lib/release";
import { BootReplay } from "./BootReplay";
import { Mark } from "./Mark";
import { ReplayBadge } from "./ReplayBadge";
import { RunStateLabel } from "./RunStateLabel";

// The top bar. While the config's `repository` is private it shows neither the version nor the
// GitHub button.
export function TopBar(): ReactNode {
  const { identity, repository, ui } = registry.config;
  const release = currentRelease(repository);
  return (
    <header className="top" data-region="top-bar">
      <BootReplay title={ui.top.replayTitle}>
        <Mark className="brand__mark" />
        {identity.uri}
      </BootReplay>
      {release === null ? null : (
        <span className="ver type-mono-badge" data-part="version">
          {release.version}
        </span>
      )}
      <div className="who type-label">
        {identity.name} · {identity.role.toLowerCase()}
      </div>
      <span className="sp" />
      {/* A plain link, so it works without JavaScript. */}
      <Link className="cvl type-mono-tool" data-part="resume" href="/resume" prefetch={false}>
        {ui.top.resume}
      </Link>
      {release === null ? null : (
        <a
          className="src type-mono-tool"
          href={release.repository}
          target="_blank"
          rel="noopener"
          aria-label={ui.top.sourceLabel}
        >
          <svg className="gh" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0016 8c0-4.42-3.58-8-8-8z" />
          </svg>
          <span>{ui.top.source}</span>
        </a>
      )}
      <RunStateLabel />
      <ReplayBadge word={ui.top.badge} title={ui.top.badgeTitle} />
    </header>
  );
}
