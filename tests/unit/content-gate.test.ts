import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import manifest from "../../package.json";
import { registry } from "../../src/lib/content/registry";

const repoRoot = path.resolve(import.meta.dirname, "../..");
const script = path.join(repoRoot, "scripts/check-content.mjs");

function run(...args: readonly string[]): { status: number | null; out: string } {
  const result = spawnSync(process.execPath, [script, "--site", "tests/sample-site", ...args], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

// The release gate passes while nothing in the content is a sample, and otherwise fails, naming
// every sample.
describe("pnpm check:content as the release gate", () => {
  it("passes with no flag while neither an item nor the identity is a sample", () => {
    expect(registry.hasSamples).toBe(false);
    const { status, out } = run();
    expect(out).toContain("no sample content remains and identity.sample is false");
    expect(status).toBe(0);
  });

  it("validates and passes under --allow-samples, which still runs the validation", () => {
    const { status, out } = run("--allow-samples");
    expect(status).toBe(0);
    expect(out).toContain(`${registry.items.length} content item(s)`);
    expect(out).toContain("cross-references resolve");
    expect(out).toContain("the release gate did not run");
  });

  it("rejects an unknown argument rather than ignoring it", () => {
    const { status, out } = run("--no-gate");
    expect(status).toBe(2);
    expect(out).toContain("unknown argument(s): --no-gate");
  });
}, 60_000);

describe("the release gate", () => {
  it("is not part of pnpm check, so unfinished content does not fail it", () => {
    expect(manifest.scripts.check).not.toContain("check:content");
    expect(manifest.scripts["check:content"]).toBe("node scripts/check-content.mjs");
  });
});
