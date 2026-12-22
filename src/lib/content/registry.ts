import { buildRegistry, type Registry } from "@/lib/content/build";
import { parseContentEntries } from "@/lib/content/load";
import { contentModules, siteConfig } from "@/lib/content/site";

export type { ContentEntry, Registry } from "@/lib/content/build";
export { buildRegistry } from "@/lib/content/build";

// Built at module load, so a bad config or content file fails the build rather than a request.
export const registry: Registry = buildRegistry(siteConfig, parseContentEntries(contentModules));
