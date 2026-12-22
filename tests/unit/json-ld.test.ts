import { describe, expect, it } from "vitest";
import agentConfig from "../sample-site/agent.config";
import { JSON_LD_CONTEXT, SAMPLE_PREFIX, jsonLdText, profilePage } from "@/lib/content/json-ld";
import type { AgentConfig } from "@/lib/schema";

function registry(config: AgentConfig, hasSamples: boolean) {
  return { config, hasSamples };
}

describe("profilePage", () => {
  it("is a ProfilePage whose person is the config's identity", () => {
    const page = profilePage(registry(agentConfig, false), "https://example.com");
    expect(page["@context"]).toBe(JSON_LD_CONTEXT);
    expect(page["@type"]).toBe("ProfilePage");
    expect(page.mainEntity).toMatchObject({
      "@type": "Person",
      name: agentConfig.identity.name,
      jobTitle: agentConfig.identity.role,
      description: agentConfig.identity.summary,
      url: "https://example.com/",
    });
  });

  it("says SAMPLE CONTENT first while any content is a sample", () => {
    const page = profilePage(registry(agentConfig, true), null);
    expect(page.mainEntity.description).toBe(`${SAMPLE_PREFIX}${agentConfig.identity.summary}`);
  });

  it("leaves the url out when the build has no origin", () => {
    const page = profilePage(registry(agentConfig, false), null);
    expect("url" in page.mainEntity).toBe(false);
  });

  it("lists every link but e-mail in sameAs, in the config's order", () => {
    const config: AgentConfig = {
      ...agentConfig,
      links: [
        { label: "GitHub", href: "https://github.com/example", kind: "github" },
        { label: "Mail", href: "mailto:someone@example.com", kind: "email" },
        { label: "LinkedIn", href: "https://www.linkedin.com/in/example", kind: "linkedin" },
      ],
    };
    expect(profilePage(registry(config, false), null).mainEntity.sameAs).toEqual([
      "https://github.com/example",
      "https://www.linkedin.com/in/example",
    ]);
  });
});

describe("jsonLdText", () => {
  it("escapes < so no string closes the script element, and parses back unchanged", () => {
    const config: AgentConfig = {
      ...agentConfig,
      identity: { ...agentConfig.identity, summary: "a </script><script>alert(1)</script> b <!--" },
    };
    const page = profilePage(registry(config, false), null);
    const text = jsonLdText(page);
    expect(text).not.toContain("<");
    expect(text).toContain("\\u003c/script>");
    expect(JSON.parse(text)).toEqual(page);
  });
});
