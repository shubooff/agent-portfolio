import { describe, expect, it } from "vitest";
import agentConfig from "../sample-site/agent.config";
import { SAMPLE_PREFIX, profilePage } from "@/lib/content/json-ld";
import { siteMetadata } from "@/lib/content/site-metadata";

// Search results and link previews show these descriptions, so while any content is a sample each
// one starts with SAMPLE CONTENT.

function descriptions(hasSamples: boolean): unknown[] {
  const meta = siteMetadata({ config: agentConfig, hasSamples }, null);
  const openGraph: unknown = meta.openGraph;
  const twitter: unknown = meta.twitter;
  const field = (value: unknown): unknown =>
    typeof value === "object" && value !== null && "description" in value
      ? value.description
      : undefined;
  return [meta.description, field(openGraph), field(twitter)];
}

describe("siteMetadata", () => {
  it("says SAMPLE CONTENT first in all three descriptions while any content is a sample", () => {
    const marked = `${SAMPLE_PREFIX}${agentConfig.identity.summary}`;
    expect(descriptions(true)).toEqual([marked, marked, marked]);
    const jsonLd = profilePage({ config: agentConfig, hasSamples: true }, null);
    expect(jsonLd.mainEntity.description).toBe(marked);
  });

  it("is the bare summary once no content is a sample", () => {
    const bare = agentConfig.identity.summary;
    expect(descriptions(false)).toEqual([bare, bare, bare]);
  });

  it("sets metadataBase only from an origin", () => {
    expect(siteMetadata({ config: agentConfig, hasSamples: false }, null).metadataBase).toBe(
      undefined,
    );
    expect(
      siteMetadata({ config: agentConfig, hasSamples: false }, "https://example.com").metadataBase,
    ).toEqual(new URL("https://example.com"));
  });
});
