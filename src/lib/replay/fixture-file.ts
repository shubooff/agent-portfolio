import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { type Trace, TraceSchema } from "@/lib/schema";
import type { TraceSource } from "./load";

// Reads a test fixture from disk. It is read, never imported, because an import from application
// code would ship the fixture in a bundle. Callers check the test flag first.

// The name comes from a URL, so it must be a plain name, and the resolved path is checked again to
// be inside the folder.
const FIXTURE_NAME = /^[a-z][a-z0-9-]*$/;
const FIXTURE_DIR = path.join("tests", "fixtures");

export type FixtureFile =
  | { readonly kind: "ok"; readonly trace: Trace }
  | { readonly kind: "bad-name" }
  | { readonly kind: "missing" }
  | { readonly kind: "not-json" }
  | { readonly kind: "not-a-trace" };

export async function readFixture(name: string): Promise<FixtureFile> {
  const root = path.resolve(FIXTURE_DIR);
  const file = path.resolve(root, `${name}.json`);
  if (!FIXTURE_NAME.test(name) || !file.startsWith(`${root}${path.sep}`)) {
    return { kind: "bad-name" };
  }

  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return { kind: "missing" };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { kind: "not-json" };
  }
  const trace = TraceSchema.safeParse(raw);
  return trace.success ? { kind: "ok", trace: trace.data } : { kind: "not-a-trace" };
}

// The same files as a source for the loader, for server code.
export const fixtureFileSource: TraceSource = async (name) => {
  const file = await readFixture(name);
  if (file.kind !== "ok") throw new Error(`fixture '${name}' could not be read (${file.kind})`);
  return file.trace;
};
