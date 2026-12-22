import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import agentConfig from "../sample-site/agent.config";
import { ColophonPanel } from "@/components/drawer/ColophonPanel";
import { TopBar } from "@/components/shell/TopBar";
import { TraceMetaProvider } from "@/components/shell/trace-meta";
import { bootLines } from "@/lib/boot";
import { llmsTxt, markdownView } from "@/lib/content/machine-text";
import { registry } from "@/lib/content/registry";
import { ogCard } from "@/lib/og-card";
import { currentRelease, siteVersion } from "@/lib/release";
import { StageProvider } from "@/lib/replay/stage-store";
import { RunStoreProvider } from "@/lib/run/store";
import { AgentConfigSchema, RepositorySchema, type Repository } from "@/lib/schema";
import { UiStoreProvider } from "@/lib/ui/store";
import * as valid from "./helpers/schema-fixtures";

// The config's `repository` field decides every surface that shows the version or links the
// repository. The visibility is set per test, and both states render the real components.

const visibility = vi.hoisted(() => ({ value: null as "private" | "public" | null }));
vi.mock("@/lib/content/registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/content/registry")>();
  return {
    ...actual,
    get registry(): typeof actual.registry {
      const { registry: base } = actual;
      if (visibility.value === null) return base;
      return {
        ...base,
        config: {
          ...base.config,
          repository: { ...base.config.repository, visibility: visibility.value },
        },
      };
    },
  };
});

afterEach(() => {
  visibility.value = null;
});

const REPOSITORY = "https://github.com/shubooff/agent-portfolio";
const ADDRESS = /github\.com\/shubooff\/agent-portfolio/;
const { top, colophon, boot } = agentConfig.ui;

function hrefs(html: string): readonly string[] {
  return [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1] ?? "");
}

function topBar(): string {
  const { model, tools, contextCards } = registry.config;
  const bar = createElement(
    StageProvider,
    null,
    createElement(TraceMetaProvider, null, createElement(TopBar)),
  );
  const config = { model, tools, contextCards };
  // Called inside a component, as React would, because its props type requires `children`.
  function Providers(): ReactNode {
    return RunStoreProvider({ config, children: createElement(UiStoreProvider, null, bar) });
  }
  return renderToStaticMarkup(createElement(Providers));
}

function colophonPanel(): string {
  return renderToStaticMarkup(createElement(ColophonPanel));
}

function release(): ReturnType<typeof currentRelease> {
  return currentRelease(registry.config.repository);
}

const access = { origin: "https://agent.example.com" } as const;

describe("the config's repository", () => {
  it("is the site's repository, public", () => {
    expect(agentConfig.repository).toEqual({ url: REPOSITORY, visibility: "public" });
  });

  it("is required, and holds a GitHub repository's address and one of two visibilities", () => {
    expect(AgentConfigSchema.safeParse(valid.config).success).toBe(true);
    const { repository: _dropped, ...without } = valid.config;
    expect(AgentConfigSchema.safeParse(without).success).toBe(false);
    const repository = (value: unknown): boolean =>
      AgentConfigSchema.safeParse({ ...valid.config, repository: value }).success;
    expect(repository({ url: "https://github.com/example/site", visibility: "public" })).toBe(true);
    for (const bad of [
      "https://github.com/example/site",
      { url: "https://github.com/example/site", visibility: "internal" },
      { url: "https://github.com/example/site/", visibility: "public" },
      { url: "http://github.com/example/site", visibility: "public" },
      { url: "https://gitlab.com/example/site", visibility: "public" },
      { url: "https://github.com/example", visibility: "public" },
      { url: "https://github.com/example/site", visibility: "public", extra: true },
    ]) {
      expect(repository(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  // The account and repository names follow GitHub's own rules.
  it.each([
    ["a/b", true],
    ["shubooff/agent-portfolio", true],
    ["a-b-c/x_y.z", true],
    ["a/.github", true],
    ["a/b.gitx", true],
    ["a/..b", true],
    [`${"a".repeat(39)}/x`, true],
    [`a/${"b".repeat(100)}`, true],
    ["a/..", false],
    ["a/.", false],
    ["-/x", false],
    ["-a/x", false],
    ["a-/x", false],
    ["a--b/x", false],
    ["a_b/x", false],
    ["a.b/x", false],
    ["a/b.git", false],
    ["a/b.GIT", false],
    ["a/b c", false],
    ["a/b/c", false],
    [`${"a".repeat(40)}/x`, false],
    [`a/${"b".repeat(101)}`, false],
  ])("takes github.com/%s: %s", (path, ok) => {
    const url = `https://github.com/${path}`;
    expect(RepositorySchema.safeParse({ url, visibility: "public" }).success).toBe(ok);
  });

  it("is the only field of the config that holds the repository's address", () => {
    function strings(value: unknown, path: string): readonly [string, string][] {
      if (typeof value === "string") return [[path, value]];
      if (Array.isArray(value)) return value.flatMap((item, i) => strings(item, `${path}.${i}`));
      if (value !== null && typeof value === "object")
        return Object.entries(value).flatMap(([key, item]) => strings(item, `${path}.${key}`));
      return [];
    }
    const found = strings(agentConfig, "config").filter(([, text]) => ADDRESS.test(text));
    expect(found.map(([path]) => path)).toEqual(["config.repository.url"]);
  });
});

describe("while the repository is private", () => {
  beforeEach(() => {
    visibility.value = "private";
  });

  it("the top bar has no version and no GitHub button", () => {
    const html = topBar();
    expect(html).not.toContain('data-part="version"');
    expect(html).not.toContain('class="src');
    expect(html).not.toContain(top.sourceLabel);
    expect(html).not.toContain(siteVersion);
    expect(html).not.toMatch(ADDRESS);
    expect(hrefs(html)).toEqual(["/resume"]);
  });

  it("the Colophon keeps its rows as text, shows no version and links nothing", () => {
    const html = colophonPanel();
    expect(html).toContain(
      `<span>${colophon.versionLabel}</span><span>${colophon.versionPrivate}</span>` +
        `<span>${colophon.sourceLabel}</span><span>${colophon.sourcePrivate}</span>`,
    );
    expect(html).toContain(`${agentConfig.identity.name} · ${colophon.signature}`);
    expect(html).not.toContain(siteVersion);
    expect(html).not.toMatch(ADDRESS);
    expect(hrefs(html)).toEqual([]);
  });

  it("the boot has no release line, the Open Graph card no version", () => {
    expect(release()).toBeNull();
    const lines = bootLines(registry, release());
    expect(lines.map((line) => line.label)).not.toContain(boot.release);
    expect(lines.at(-1)?.label).toBe(boot.limits);
    expect(ogCard(registry, release()).version).toBeNull();
  });

  it("the machine text names no source of this site and nothing in the repository", () => {
    for (const text of [llmsTxt(registry, access), markdownView(registry)]) {
      expect(text).not.toMatch(ADDRESS);
      expect(text).not.toContain("Source of this site");
    }
  });
});

describe("while the repository is public", () => {
  it("the top bar shows the version, and its button links the repository", () => {
    visibility.value = "public";
    const html = topBar();
    expect(html).toContain(
      `<span class="ver type-mono-badge" data-part="version">${siteVersion}</span>`,
    );
    const button = html.match(/<a class="src[^"]*"[^>]*>/)?.[0] ?? "";
    expect(button).toContain(`href="${REPOSITORY}"`);
    expect(button).toContain(`aria-label="${top.sourceLabel}"`);
    expect(html).toContain(`<span>${top.source}</span></a>`);
  });

  it("the Colophon shows the version, links the repository and signs with the version", () => {
    visibility.value = "public";
    const html = colophonPanel();
    expect(html).toContain(`<span>${colophon.versionLabel}</span><span>${siteVersion}</span>`);
    expect(html).toContain(
      `<span>${colophon.sourceLabel}</span><a href="${REPOSITORY}" target="_blank" rel="noopener">github.com/shubooff/agent-portfolio</a>`,
    );
    expect(html).toContain(`${agentConfig.identity.name} · ${siteVersion} · ${colophon.signature}`);
    expect(hrefs(html)).toEqual([REPOSITORY]);
  });

  it("the boot's last line and the Open Graph card show the version", () => {
    visibility.value = "public";
    expect(bootLines(registry, release()).at(-1)).toMatchObject({
      label: boot.release,
      value: siteVersion,
    });
    expect(ogCard(registry, release()).version).toBe(siteVersion);
  });

  it("/llms.txt lists the source of this site", () => {
    visibility.value = "public";
    const text = llmsTxt(registry, access);
    expect(text).toContain(`- [Source of this site](${REPOSITORY})`);
  });
});

it("one field decides both states", () => {
  const repository: Repository = { url: REPOSITORY, visibility: "public" };
  expect(currentRelease(repository)).not.toBeNull();
  expect(currentRelease({ ...repository, visibility: "private" })).toBeNull();
});
