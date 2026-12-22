import type { ReactNode } from "react";
import { ruleNumber, stackRows } from "@/lib/content/colophon";
import { registry } from "@/lib/content/registry";
import { currentRelease } from "@/lib/release";
import { Mark } from "@/components/shell/Mark";

// The Colophon tab, server-rendered. While the config's `repository` is private, the version and
// source rows stay but link nowhere. The `#rules` heading takes focus from the `/rules` command by
// script only, so it is out of the tab order.
export function ColophonPanel(): ReactNode {
  const { identity, repository, ui } = registry.config;
  const { colophon } = ui;
  const release = currentRelease(repository);
  return (
    <>
      <div className="ans-k type-mono-badge">{colophon.kicker}</div>
      <h2 className="ans-t type-display">{colophon.title}</h2>
      <p className="ans-line type-body-answer">{colophon.line}</p>
      <div className="col-rows">
        <span>{colophon.versionLabel}</span>
        <span>{release?.version ?? colophon.versionPrivate}</span>
        <span>{colophon.sourceLabel}</span>
        {release === null ? (
          <span>{colophon.sourcePrivate}</span>
        ) : (
          <a href={release.repository} target="_blank" rel="noopener">
            {release.repository.replace(/^https:\/\//, "")}
          </a>
        )}
        {stackRows(colophon.stack).map((row) => [
          <span key={`${row.label}-label`}>{row.label}</span>,
          <span key={`${row.label}-text`}>{row.text}</span>,
        ])}
      </div>
      <h3 className="ans-k rules-h type-mono-badge" id="rules" tabIndex={-1}>
        {colophon.rulesTitle}
      </h3>
      <ol className="rules">
        {colophon.rules.map((rule) => (
          <li key={rule.rule} className="type-rule" data-rule={ruleNumber(rule.rule)}>
            {rule.text}
          </li>
        ))}
      </ol>
      <div className="sig">
        <Mark className="sig__mark" />
        {release === null
          ? `${identity.name} · ${colophon.signature}`
          : `${identity.name} · ${release.version} · ${colophon.signature}`}
      </div>
    </>
  );
}
