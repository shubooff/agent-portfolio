import { globSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { type ModuleGraph, moduleGraph } from "../helpers/module-graph";

// Email leaves the site from one place only: `POST /api/contact`, after a person approves a draft.
// These tests walk the imports, so no other code can reach the sender without failing here.

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const SENDER = "src/lib/agent/dispatch.ts";
const CONTACT_ROUTE = "src/app/api/contact/route.ts";
const AGENT_ROUTE = "src/app/api/agent/route.ts";

function problems({ files, packages, unknown }: ModuleGraph): string[] {
  return [
    ...[SENDER, CONTACT_ROUTE].filter((file) => files.has(file)),
    ...(packages.has("resend") ? ["resend"] : []),
    ...unknown,
  ];
}

describe("the email sender", () => {
  it("is reached by no file but the contact route", () => {
    const entries = globSync("src/**/*.{ts,tsx,mjs}", { cwd: ROOT }).filter(
      (file) => file !== SENDER && file !== CONTACT_ROUTE,
    );
    expect(entries).toContain(AGENT_ROUTE);
    expect(problems(moduleGraph(ROOT, entries))).toEqual([]);
  });

  it("is found from the contact route, so the walk is a real one", () => {
    const { files, packages } = moduleGraph(ROOT, [CONTACT_ROUTE]);
    expect(files).toContain(SENDER);
    expect([...packages]).toEqual(expect.arrayContaining(["resend", "botid"]));
  });
});

it("the agent route uses only the packages on this list", () => {
  const { files, packages } = moduleGraph(ROOT, [AGENT_ROUTE]);
  expect(files).toContain("content/about.ts");
  expect([...packages].toSorted()).toEqual([
    "@ai-sdk/anthropic",
    "ai",
    "botid",
    "next",
    "redis",
    "server-only",
    "zod",
  ]);
});

describe("the walk notices every way to load a module", () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "module-graph-"));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  const write = (root: string, file: string, text: string): void => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  };

  it.each([
    ["import", 'import { send } from "@/lib/agent/relay"; send();'],
    ["side-effect import", 'import "../../../lib/agent/relay";'],
    ["type import", 'import type { A } from "@/lib/agent/relay";'],
    ["export from", 'export { send } from "@/lib/agent/relay";'],
    ["export *", 'export * from "@/lib/agent/relay";'],
    ["import()", 'export const go = () => import("@/lib/agent/relay");'],
    ["import() of a template", "export const go = () => import(`@/lib/agent/relay`);"],
    ["require()", 'export const go = () => require("@/lib/agent/relay");'],
    ["import = require()", 'import relay = require("@/lib/agent/relay"); relay;'],
    ["import.meta.glob()", 'export const all = import.meta.glob("/src/lib/agent/*.ts");'],
    ["glob list", 'export const all = import.meta.glob(["../../../lib/agent/*.ts"]);'],
    ["the package itself", 'import { Resend } from "resend"; Resend;'],
    ["a computed import()", "export const go = (name: string) => import(name);"],
    ["a computed require()", "export const go = (name: string) => require(name);"],
    ["a missing file", 'import "./moved";'],
    ["createRequire", 'import { createRequire } from "node:module"; createRequire("/");'],
    ["eval", 'export const go = () => eval("1");'],
    ["new Function", 'export const go = new Function("return 1");'],
  ])("%s", (name, code) => {
    const root = path.join(scratch, name.replaceAll(/\W+/g, "-"));
    write(root, SENDER, 'import { Resend } from "resend"; export const send = () => Resend;');
    write(root, "src/lib/agent/relay.ts", 'export { send } from "./dispatch"; export type A = 1;');
    write(root, AGENT_ROUTE, code);
    expect(problems(moduleGraph(root, [AGENT_ROUTE]))).not.toEqual([]);
  });

  it("ignores imports inside comments and strings", () => {
    const root = path.join(scratch, "text");
    write(root, AGENT_ROUTE, '// import "resend"\nexport const note = \'import "resend"\';');
    expect(problems(moduleGraph(root, [AGENT_ROUTE]))).toEqual([]);
  });
});
