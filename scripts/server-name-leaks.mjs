// Finds server variables that leaked into the browser's files. A name counts where it is code, not
// where a message mentions it, because framework chunks name variables like `VERCEL_URL` in prose.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

/** The error text of `src/env.ts`'s server table; the check fails if the module stops holding it. */
export const ENV_MODULE_MARKER = "Invalid server environment";

/**
 * Every file under `dir`, recursively; none when it does not exist.
 * @param {string} dir
 * @param {string[]} [files]
 * @returns {string[]}
 */
export function walk(dir, files = []) {
  if (!existsSync(dir)) return files;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, files);
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

const NAME = /^[A-Z][A-Z0-9_]*$/;
// Not part of a longer identifier.
const END = "(?![\\w$])";

/**
 * The code shapes of one server variable's name, each with what it is called in a failure. The
 * bundler rewrites `process.env.NAME` to a read such as `t.default.env.NAME`, so searching for
 * `process.env` would miss a real leak. Where code and prose look the same, a shape reports a leak.
 * @param {string} name
 * @returns {[string, RegExp][]}
 */
function shapes(name) {
  if (!NAME.test(name))
    throw new Error(`not an environment variable name: ${JSON.stringify(name)}`);
  return [
    // No whitespace after the dot: code never has it, and prose ("is not set. VERCEL_URL") does.
    [
      "a member read",
      new RegExp(
        `(?:\\?\\.|\\.)${name}${END}(?![ \\t]+(?!(?:in|instanceof)${END})[A-Za-z]|["']|\\.(?:[ "']|$))`,
      ),
    ],
    ["a bracket read", new RegExp(`(?:[\\w$)\\]\`]|\\?\\.)\\s*\\[\\s*(["'\`])${name}\\1\\s*\\]`)],
    [
      "an object key",
      new RegExp(`[{,]\\s*(?:${name}${END}|(["'])${name}\\1|\\\\"${name}\\\\")\\s*:`),
    ],
    ["a shorthand key", new RegExp(`[{,]${name}[,}]`)],
    [
      "a key destructured from env",
      new RegExp(
        `\\{[^{}]*(?<![\\w$"'])${name}${END}[^{}]*\\}\\s*=\\s*(?:[\\w$]+\\s*\\.\\s*)*env${END}`,
      ),
    ],
  ];
}

/**
 * The leaks in one file's text: one line per name and shape found, plus the env module's marker.
 * An empty list means nothing leaked, whatever the text mentions.
 * @param {string} text
 * @param {readonly string[]} names
 * @returns {string[]}
 */
export function serverNameLeaks(text, names) {
  const found = [];
  if (text.includes(ENV_MODULE_MARKER)) found.push(`the env module (${ENV_MODULE_MARKER})`);
  for (const name of names) {
    for (const [shape, pattern] of shapes(name)) {
      const match = pattern.exec(text);
      if (match !== null) found.push(`${name} as ${shape} (${match[0].trim()})`);
    }
  }
  return found;
}

/**
 * The leaks in every file under `dir`, as `<file> holds <leak>`. Source maps are skipped: the
 * browser does not run them, and a module that leaked is in its chunk as well.
 * @param {string} dir
 * @param {readonly string[]} names
 * @param {string} [relativeTo]
 * @returns {string[]}
 */
export function serverNameLeaksIn(dir, names, relativeTo = dir) {
  const hits = [];
  for (const file of walk(dir)) {
    if (file.endsWith(".map")) continue;
    for (const leak of serverNameLeaks(readFileSync(file, "latin1"), names)) {
      hits.push(`${path.relative(relativeTo, file)} holds ${leak}`);
    }
  }
  return hits;
}
