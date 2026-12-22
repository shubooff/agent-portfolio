import { describe, expect, it } from "vitest";
import agentConfig from "../sample-site/agent.config";
import manifest from "../../package.json" with { type: "json" };
import { parseSiteOrigin, siteOrigin } from "../../src/env";
import { ruleNumber, stackRows } from "@/lib/content/colophon";
import { MCP_PATH, mcpCallText, mcpRows, mcpSnippet } from "@/lib/content/mcp-snippet";
import { stackMajor } from "@/lib/release";
import { reduceAll } from "@/lib/run/reducer";
import { mcpCall } from "@/lib/run/selectors";
import { initialState } from "@/lib/run/state";
import { AgentConfigSchema, type AgentConfig, StackPackageSchema } from "@/lib/schema";
import { DEFAULT_E2E_ORIGIN, e2eOrigin } from "../e2e/helpers/origin";
import { fixture } from "./helpers/runs";
import * as valid from "./helpers/schema-fixtures";

// What the MCP and Colophon tabs build from the config.

const words = agentConfig.ui.mcp;

describe("the MCP tab", () => {
  it("builds the install command from the server name and the origin", () => {
    expect(mcpSnippet("agent-portfolio", "https://example.com")).toBe(
      "claude mcp add --transport http agent-portfolio https://example.com/api/mcp",
    );
    expect(MCP_PATH).toBe("/api/mcp");
  });

  it("reads the origin without demanding it, and refuses one that is not an http(s) URL", () => {
    expect(parseSiteOrigin(undefined)).toBeNull();
    expect(parseSiteOrigin("")).toBeNull();
    expect(parseSiteOrigin("https://example.com/")).toBe("https://example.com");
    expect(parseSiteOrigin("https://example.com/some/path")).toBe("https://example.com");
    expect(parseSiteOrigin("http://127.0.0.1:3100")).toBe("http://127.0.0.1:3100");
    expect(() => parseSiteOrigin("not-a-url")).toThrowError(/NEXT_PUBLIC_SITE_ORIGIN/);
    expect(() => parseSiteOrigin("ftp://example.com")).toThrowError(/NEXT_PUBLIC_SITE_ORIGIN/);
  });

  it("falls back to the production domain Vercel sets, and prefers the configured origin", () => {
    const domain = "portfolio.example.com";
    expect(siteOrigin("https://example.com", domain)).toBe("https://example.com");
    expect(siteOrigin("", domain)).toBe("https://portfolio.example.com");
    expect(siteOrigin("", "")).toBeNull();
  });

  it("marks a tool exposed only when the server serves it", () => {
    const served = ["get_about", "get_skills", "get_projects", "get_roles", "get_lab"] as const;
    expect(mcpRows(agentConfig.tools, served).map((row) => [row.name, row.exposure])).toEqual([
      ["get_about", "exposed"],
      ["get_skills", "exposed"],
      ["get_projects", "exposed"],
      ["get_roles", "exposed"],
      ["get_lab", "exposed"],
      ["draft_contact", "never"],
    ]);
    const later = agentConfig.tools.map((tool) =>
      tool.name === "get_lab"
        ? { ...tool, status: "later" as const, mcp: "later" as const, query: null }
        : tool,
    );
    expect(mcpRows(later, served.slice(0, 4)).find((row) => row.name === "get_lab")?.exposure).toBe(
      "later",
    );
    expect(
      mcpRows(agentConfig.tools, served.slice(0, 4)).find((row) => row.name === "get_lab")
        ?.exposure,
    ).toBe("never");
    expect(mcpRows(agentConfig.tools, []).filter((row) => row.exposure === "exposed")).toEqual([]);
    expect(mcpRows(agentConfig.tools, served).map((row) => row.returns)).toEqual(
      agentConfig.tools.map((tool) => tool.returns),
    );
  });

  it("prints the recorded call from the call's fields, and no JSON-RPC envelope", () => {
    const events = fixture("mcp-run").events;
    const call = events.find((event) => event.type === "tool-call");
    const result = events.find((event) => event.type === "tool-result");
    if (call?.type !== "tool-call" || result?.type !== "tool-result") throw new Error("mcp-run");

    const afterCall = mcpCall(reduceAll(initialState(), events.slice(0, 2)));
    expect(afterCall).not.toBeNull();
    if (afterCall === null) return;
    const request = mcpCallText(afterCall, words);
    expect(request).toBe(
      `${words.request} · ${words.method} get_skills\n${JSON.stringify(call.input, null, 2)}`,
    );

    const done = mcpCall(reduceAll(initialState(), events));
    if (done === null) throw new Error("no call");
    const text = mcpCallText(done, words);
    expect(text).toBe(
      `${request}\n\n${words.response}\n${JSON.stringify(
        {
          summary: result.summary,
          itemCount: result.itemCount,
          sourceIds: result.sourceIds,
          durationMs: result.durationMs,
        },
        null,
        2,
      )}`,
    );
    expect(text).not.toContain("jsonrpc");
    expect(text).not.toMatch(/"id"\s*:/);
  });

  it("finds no MCP call in a web run or before any run", () => {
    expect(mcpCall(initialState())).toBeNull();
    expect(mcpCall(reduceAll(initialState(), fixture("fit-run").events))).toBeNull();
  });
});

describe("the Colophon tab", () => {
  const stack = agentConfig.ui.colophon.stack;

  it("prints one row per stack entry, with the package's major version", () => {
    const rows = stackRows(stack);
    expect(rows.map((row) => row.label)).toEqual(stack.map((row) => row.label));
    expect(rows[0]).toEqual({
      label: "framework",
      text: `Next.js ${stackMajor("next")} on Vercel`,
    });
    for (const row of rows) expect(row.text).not.toContain("{major}");
  });

  it("prints a house rule's number as two digits", () => {
    expect(ruleNumber(3)).toBe("03");
    expect(ruleNumber(12)).toBe("12");
  });
});

describe("the Colophon's config refinements", () => {
  function withColophon(colophon: Partial<AgentConfig["ui"]["colophon"]>): unknown {
    return {
      ...valid.config,
      ui: { ...valid.config.ui, colophon: { ...valid.config.ui.colophon, ...colophon } },
    };
  }

  it("accepts the fixture's config", () => {
    expect(AgentConfigSchema.safeParse(valid.config).success).toBe(true);
  });

  it("refuses a package named twice, a {major} without a package and a package without one", () => {
    const twice = withColophon({
      stack: [
        { label: "a", package: "next", text: "Next.js {major}" },
        { label: "b", package: "next", text: "Next {major}" },
      ],
    });
    expect(AgentConfigSchema.safeParse(twice).success).toBe(false);
    const slotless = withColophon({ stack: [{ label: "a", package: "zod", text: "Zod" }] });
    expect(AgentConfigSchema.safeParse(slotless).success).toBe(false);
    const orphan = withColophon({ stack: [{ label: "a", package: null, text: "v{major}" }] });
    expect(AgentConfigSchema.safeParse(orphan).success).toBe(false);
  });

  it("refuses two stack rows with one label, which keys the row on the page", () => {
    const twice = withColophon({
      stack: [
        { label: "motion", package: null, text: "CSS" },
        { label: "motion", package: null, text: "Web Animations" },
      ],
    });
    const result = AgentConfigSchema.safeParse(twice);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.message)).toContain(
      "stack row 'motion' is listed twice",
    );
  });

  it("refuses a rule number given twice, and a package the build does not know", () => {
    const twice = withColophon({
      rules: [
        { rule: 3, text: "One." },
        { rule: 3, text: "Two." },
      ],
    });
    expect(AgentConfigSchema.safeParse(twice).success).toBe(false);
    const unknown = {
      ...valid.config.ui.colophon,
      stack: [{ label: "a", package: "react", text: "{major}" }],
    };
    expect(
      AgentConfigSchema.safeParse({
        ...valid.config,
        ui: { ...valid.config.ui, colophon: unknown },
      }).success,
    ).toBe(false);
  });
});

describe("the package versions", () => {
  it.each(StackPackageSchema.options)("reads the major version of %s", (name) => {
    expect(stackMajor(name)).toBe(
      /^\d+/.exec(manifest.dependencies[name])?.[0] ?? "a version range",
    );
  });
});

describe("the origin the MCP browser test expects", () => {
  // `test:e2e` builds with `${NEXT_PUBLIC_SITE_ORIGIN:-default}`: an empty value is the default.
  it("is the build's default when the variable is unset or empty, as the script's `:-` reads it", () => {
    expect(e2eOrigin(undefined)).toBe(DEFAULT_E2E_ORIGIN);
    expect(e2eOrigin("")).toBe(DEFAULT_E2E_ORIGIN);
  });

  it("is the variable when it names one", () => {
    expect(e2eOrigin("http://127.0.0.1:3381")).toBe("http://127.0.0.1:3381");
  });
});
