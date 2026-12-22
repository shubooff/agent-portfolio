import type { Registry } from "@/lib/content/build";

// The page's JSON-LD: a `ProfilePage` about the person, from the config alone.

export const JSON_LD_CONTEXT = "https://schema.org";
export const SAMPLE_PREFIX = "SAMPLE CONTENT — ";

export type ProfilePage = {
  readonly "@context": typeof JSON_LD_CONTEXT;
  readonly "@type": "ProfilePage";
  readonly mainEntity: {
    readonly "@type": "Person";
    readonly name: string;
    readonly jobTitle: string;
    readonly description: string;
    readonly url?: string;
    readonly sameAs: readonly string[];
  };
};

/**
 * The site's description for crawlers and link previews. While any content is a sample it says so
 * first, so a crawler does not publish sample claims as fact.
 */
export function publicDescription(registry: Pick<Registry, "config" | "hasSamples">): string {
  return `${registry.hasSamples ? SAMPLE_PREFIX : ""}${registry.config.identity.summary}`;
}

// Without an origin the person's `url` is left out rather than guessed. An e-mail link is a way to
// write, not a profile, so it is not in `sameAs`.
export function profilePage(
  registry: Pick<Registry, "config" | "hasSamples">,
  origin: string | null,
): ProfilePage {
  const { identity, links } = registry.config;
  return {
    "@context": JSON_LD_CONTEXT,
    "@type": "ProfilePage",
    mainEntity: {
      "@type": "Person",
      name: identity.name,
      jobTitle: identity.role,
      description: publicDescription(registry),
      ...(origin === null ? {} : { url: `${origin}/` }),
      sameAs: links.filter((link) => link.kind !== "email").map((link) => link.href),
    },
  };
}

// The text of the script element. `<` is written as its JSON escape, so no content string can close
// the element or open a comment inside it.
export function jsonLdText(value: ProfilePage): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}
