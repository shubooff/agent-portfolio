// Loads the application's TypeScript modules under plain Node, which cannot resolve extensionless
// or `@/` specifiers and has no `import.meta.glob`. Call `registerTsHooks()` before importing from
// `src/`.
import { existsSync, readdirSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const repoRoot = path.resolve(import.meta.dirname, "..");

function firstThatExists(...candidates) {
  return candidates.find((candidate) => existsSync(candidate));
}

let registered = false;

export function registerTsHooks() {
  if (registered) return;
  registered = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith("@/")) {
        const base = path.join(repoRoot, "src", specifier.slice(2));
        const file = firstThatExists(`${base}.ts`, path.join(base, "index.ts"), base);
        if (file === undefined) throw new Error(`cannot resolve '${specifier}'`);
        return { url: pathToFileURL(file).href, shortCircuit: true };
      }
      try {
        return nextResolve(specifier, context);
      } catch (error) {
        if (!specifier.startsWith(".")) throw error;
        const base = path.join(path.dirname(fileURLToPath(context.parentURL)), specifier);
        const file = firstThatExists(`${base}.ts`, path.join(base, "index.ts"));
        if (file === undefined) throw error;
        return { url: pathToFileURL(file).href, shortCircuit: true };
      }
    },
  });
}

export function moduleUrl(...parts) {
  return pathToFileURL(path.join(repoRoot, ...parts)).href;
}

function contentFiles(dir, found = []) {
  if (!existsSync(dir)) return found;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) contentFiles(full, found);
    else if (entry.isFile() && entry.name.endsWith(".ts")) found.push(full);
  }
  return found;
}

/**
 * The registry over `agent.config.ts` and every file under `content/`, in the repository or, for the
 * tests, in another folder. Throws an Error whose
 * message names the file and the failing field, as the build's loader does.
 */
export async function loadRegistry(siteRoot = repoRoot) {
  registerTsHooks();
  const { parseContentEntries } = await import(moduleUrl("src/lib/content/load.ts"));
  const { buildRegistry } = await import(moduleUrl("src/lib/content/build.ts"));
  const config = (await import(pathToFileURL(path.join(siteRoot, "agent.config.ts")).href)).default;
  const modules = {};
  for (const file of contentFiles(path.join(siteRoot, "content"))) {
    const key = `/${path.relative(siteRoot, file).split(path.sep).join("/")}`;
    try {
      modules[key] = await import(pathToFileURL(file).href);
    } catch (error) {
      throw new Error(
        `${key}: could not be imported\n${error instanceof Error ? error.message : error}`,
        { cause: error },
      );
    }
  }
  return buildRegistry(config, parseContentEntries(modules));
}
