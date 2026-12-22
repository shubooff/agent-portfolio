import siteConfig from "./agent.config";

// The site the tests run against, in place of `src/lib/content/site.ts`. It is a copy of the
// template's own person, so the tests do not depend on what is in `agent.config.ts` and `content/`.

export { siteConfig };

const ROOT = "/tests/sample-site";
const modules: Readonly<Record<string, unknown>> = import.meta.glob(
  "/tests/sample-site/content/**/*.ts",
  { eager: true },
);

export const contentModules: Readonly<Record<string, unknown>> = Object.fromEntries(
  Object.entries(modules).map(([file, module]) => [file.replace(ROOT, ""), module]),
);

export const tracesDir = "tests/sample-site/traces";
