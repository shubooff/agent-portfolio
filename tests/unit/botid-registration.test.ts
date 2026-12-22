import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// A route missing from the `initBotId({ protect: [...] })` list in `src/instrumentation-client.ts`
// makes `checkBotId()` in its handler report a bot. Every route that calls `checkBotId()` must be
// in that list, with the methods it exports.

const repoRoot = path.resolve(import.meta.dirname, "..", "..");
const CLIENT = path.join(repoRoot, "src", "instrumentation-client.ts");

function routeFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) routeFiles(full, found);
    else if (/^route\.[cm]?[jt]sx?$/.test(entry.name)) found.push(full);
  }
  return found;
}

/** `src/app/api/contact/route.ts` to `/api/contact`. */
function pathOf(file: string): string {
  const relative = path.relative(path.join(repoRoot, "src", "app"), path.dirname(file));
  return `/${relative.split(path.sep).join("/")}`;
}

const routes = routeFiles(path.join(repoRoot, "src", "app"));
const client = readFileSync(CLIENT, "utf8");

describe("BotID registration", () => {
  it("protects /api/agent and /api/contact, so this suite is not vacuous", () => {
    const protectedRoutes = routes
      .filter((file) => readFileSync(file, "utf8").includes("checkBotId("))
      .map(pathOf)
      .sort();
    expect(protectedRoutes).toEqual(["/api/agent", "/api/contact"]);
  });

  for (const file of routes) {
    const source = readFileSync(file, "utf8");
    if (!source.includes("checkBotId(")) continue;
    const route = pathOf(file);

    it(`lists ${route} in initBotId's protect array`, () => {
      expect(client).toContain(`path: "${route}"`);
    });

    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      if (!new RegExp(`export\\s+async\\s+function\\s+${method}\\b`).test(source)) continue;
      it(`lists ${route} for ${method}`, () => {
        // `*` matches any method, so either spelling satisfies the registration.
        const listed =
          new RegExp(`path:\\s*"${route}"[^}]*method:\\s*"(?:${method}|\\*)"`).test(client) ||
          new RegExp(`method:\\s*"(?:${method}|\\*)"[^}]*path:\\s*"${route}"`).test(client);
        expect(listed).toBe(true);
      });
    }
  }

  it("calls initBotId from botid/client/core, in the one file Next.js loads first", () => {
    expect(client).toContain('from "botid/client/core"');
    expect(client).toContain("initBotId(");
    // A second instrumentation file at the root would be ignored for this one (Next.js tries
    // `src/` first), so a registration added there would do nothing.
    expect(() => readFileSync(path.join(repoRoot, "instrumentation-client.ts"))).toThrow();
  });
});
