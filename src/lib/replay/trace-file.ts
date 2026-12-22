import "server-only";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import * as z from "zod";
import { tracesDir } from "@/lib/content/site";
import { type Trace, TraceSchema } from "@/lib/schema";

// Reads the recorded traces from disk at build time. Each is served by its own prerendered route,
// `/traces/<queryId>`, so none is in the first load or in a client bundle.

// Checked before an id becomes part of a path.
const TRACE_ID = /^[a-z][a-z0-9-]*$/;
// Relative to the directory `next build` runs in.
const TRACE_DIR = path.resolve(tracesDir);

/** Whether `traces/` holds a file for a query. `dir` is for the tests. */
export function hasRecording(queryId: string, dir: string = TRACE_DIR): boolean {
  return TRACE_ID.test(queryId) && existsSync(path.join(dir, `${queryId}.json`));
}

/** The query ids `traces/` holds a file for, among the ids given (the featured queries). */
export async function recordedQueryIds(featured: readonly string[]): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(TRACE_DIR);
  } catch {
    return [];
  }
  return featured.filter((id) => TRACE_ID.test(id) && names.includes(`${id}.json`));
}

/**
 * The trace recorded for a query, or null when there is none. A file that is not a valid trace
 * throws, so a broken recording fails the build instead of reaching a visitor. `dir` is for the
 * tests.
 */
export async function readRecordedTrace(
  queryId: string,
  dir: string = TRACE_DIR,
): Promise<Trace | null> {
  if (!TRACE_ID.test(queryId)) return null;
  const name = `traces/${queryId}.json`;
  let text: string;
  try {
    text = await readFile(path.join(dir, `${queryId}.json`), "utf8");
  } catch {
    return null;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `${name} is not JSON: ${error instanceof Error ? error.message : String(error)}`,
      {
        cause: error,
      },
    );
  }
  const parsed = TraceSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`${name} is not a valid trace:\n${z.prettifyError(parsed.error)}`);
  }
  if (parsed.data.queryId !== queryId) {
    throw new Error(`${name} holds query '${parsed.data.queryId}'`);
  }
  return parsed.data;
}
