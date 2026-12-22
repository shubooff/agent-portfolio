import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseRouteArgs } from "../../scripts/check-routes-args.mjs";

// `check:routes` reads `--port <n>` and `--port=<n>` alike, and an unknown or malformed argument
// exits 2 with a message.

describe("check:routes' arguments", () => {
  it.each([
    [[], { build: false, port: 3150 }],
    [["--build"], { build: true, port: 3150 }],
    [["--port", "3361"], { build: false, port: 3361 }],
    [["--port=3361"], { build: false, port: 3361 }],
    [["--build", "--port=3361"], { build: true, port: 3361 }],
    [["--port", "3361", "--build"], { build: true, port: 3361 }],
  ])("reads %j", (args, expected) => {
    expect(parseRouteArgs(args)).toEqual({ ok: true, ...expected });
  });

  it.each([
    [["--prot", "3361"], /unknown argument --prot/],
    [["3361"], /unknown argument 3361/],
    [["--port"], /--port needs a port number/],
    [["--port="], /--port needs a port number/],
    [["--port=abc"], /--port needs a port number/],
    [["--port", "--build"], /--port needs a port number/],
    [["--port", "70000"], /--port needs a port number/],
    [["--port=3361.5"], /--port needs a port number/],
    [["--build=yes"], /unknown argument --build=yes/],
  ])("refuses %j", (args, message) => {
    const parsed = parseRouteArgs(args);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toMatch(message);
  });

  it("exits 2 with the message before it builds or starts anything", () => {
    const script = path.join(import.meta.dirname, "../../scripts/check-no-test-routes.mjs");
    const run = spawnSync(process.execPath, [script, "--port=nope"], { encoding: "utf8" });
    expect(run.status).toBe(2);
    expect(run.stderr).toMatch(/check:routes: --port needs a port number/);
    const unknown = spawnSync(process.execPath, [script, "--prot=3361"], { encoding: "utf8" });
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toMatch(/check:routes: unknown argument --prot=3361/);
  });
});
