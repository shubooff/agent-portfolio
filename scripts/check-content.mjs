// Validates agent.config.ts, content/ and traces/ with the application's own schemas, without a
// build. It is also a release gate: it fails while any content is marked `sample: true`, unless
// `--allow-samples` is passed. `--site <folder>` checks another folder, which the tests use.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import * as z from "zod";
import { loadRegistry, moduleUrl, registerTsHooks, repoRoot } from "./node-registry.mjs";

const args = process.argv.slice(2);
const allowSamples = args.includes("--allow-samples");
const siteAt = args.indexOf("--site");
const site = siteAt === -1 ? "." : args[siteAt + 1];
const unknown = args.filter(
  (arg, index) =>
    arg !== "--allow-samples" && (siteAt === -1 || (index !== siteAt && index !== siteAt + 1)),
);
if (site === undefined) unknown.push("--site without a folder");
if (unknown.length > 0) {
  console.error(`check:content: unknown argument(s): ${unknown.join(", ")}`);
  console.error("check:content: usage: pnpm check:content [--allow-samples] [--site <folder>]");
  process.exit(2);
}

function fail(message) {
  console.error(`check:content: ${message}`);
  process.exit(1);
}

const siteRoot = path.resolve(repoRoot, site);

registerTsHooks();
const { TraceSchema } = await import(moduleUrl("src/lib/schema/index.ts"));
const { traceProblems } = await import(moduleUrl("src/lib/content/traces.ts"));

let registry;
try {
  registry = await loadRegistry(siteRoot);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

const tracesDir = path.join(siteRoot, "traces");
const traceFiles = existsSync(tracesDir)
  ? readdirSync(tracesDir)
      .filter((name) => name.endsWith(".json"))
      .toSorted()
  : [];

for (const name of traceFiles) {
  const file = `traces/${name}`;
  let data;
  try {
    data = JSON.parse(readFileSync(path.join(tracesDir, name), "utf8"));
  } catch (error) {
    fail(`${file}: is not valid JSON\n${error instanceof Error ? error.message : error}`);
  }
  const parsed = TraceSchema.safeParse(data);
  if (!parsed.success) {
    fail(`${file}: does not match TraceSchema\n${z.prettifyError(parsed.error)}`);
  }
  if (`${parsed.data.queryId}.json` !== name) {
    fail(`${file}: holds queryId '${parsed.data.queryId}'; the file must be named after it`);
  }
  const problems = traceProblems(parsed.data, registry);
  if (problems.length > 0) {
    fail(
      `${file}: fails the trace checks (stale against the registry, or not plain text)\n${problems.map((p) => `  ${p}`).join("\n")}`,
    );
  }
}

const areas = new Set(registry.items.filter((i) => i.kind === "skill").map((i) => i.area));
for (const { id, mcp } of registry.featured) {
  const area = mcp?.input.area;
  if (area !== undefined && !areas.has(area)) {
    fail(`agent.config.ts: query '${id}' asks for the skill area '${area}', which no skill has`);
  }
}

console.log(
  `check:content: agent.config.ts, ${registry.items.length} content item(s) and ${traceFiles.length} trace file(s) validate; cross-references resolve.`,
);

// The release gate.
const samples = registry.items.filter((item) => item.sample).map((item) => item.id);
const identityIsSample = registry.config.identity.sample;

if (allowSamples) {
  console.log(
    `check:content: --allow-samples, so the release gate did not run. ${samples.length} sample item(s); identity.sample is ${identityIsSample}.`,
  );
  process.exit(0);
}

if (samples.length > 0 || identityIsSample) {
  for (const id of samples) {
    console.error(`check:content: ${id} carries sample: true`);
  }
  if (identityIsSample) {
    console.error("check:content: agent.config.ts identity.sample is true");
  }
  fail(
    `${samples.length} sample content item(s)${identityIsSample ? " and a sample identity" : ""} remain. ` +
      "Use --allow-samples to validate without it.",
  );
}

console.log(
  "check:content: no sample content remains and identity.sample is false. The release gate passes.",
);
