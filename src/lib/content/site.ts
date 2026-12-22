import siteConfig from "../../../agent.config";

// Everything that makes the site yours: the config, the content and the folder of recorded runs. All
// other code reads them from here. The tests swap this module for `tests/sample-site/site.ts`, so
// changing your content never breaks them.

export { siteConfig };

// Turbopack resolves this glob at build time, so a new content file needs no registration. Plain
// Node has no `import.meta.glob`, so scripts/check-content.mjs walks content/ itself.
export const contentModules: Readonly<Record<string, unknown>> = import.meta.glob(
  "/content/**/*.ts",
  { eager: true },
);

export const tracesDir = "traces";
