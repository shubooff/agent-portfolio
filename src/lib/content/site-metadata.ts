import type { Metadata } from "next";
import type { Registry } from "@/lib/content/build";
import { publicDescription } from "@/lib/content/json-ld";

// The root layout's metadata. The Open Graph image comes from `opengraph-image.tsx`. Without an
// origin `metadataBase` is left out, and Next.js uses its own fallback instead of a guessed host.
export function siteMetadata(
  registry: Pick<Registry, "config" | "hasSamples">,
  origin: string | null,
): Metadata {
  const { identity } = registry.config;
  const description = publicDescription(registry);
  return {
    ...(origin === null ? {} : { metadataBase: new URL(origin) }),
    title: identity.name,
    description,
    alternates: { types: { "text/plain": "/llms.txt" } },
    openGraph: {
      type: "profile",
      title: identity.name,
      description,
      siteName: identity.uri,
    },
    twitter: {
      card: "summary_large_image",
      title: identity.name,
      description,
    },
  };
}
