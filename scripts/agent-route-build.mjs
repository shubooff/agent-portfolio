// Fails if a built route holds a mail client or the contact sender, which a scan of the source can
// miss. Turbopack writes `<route>.js`, which names its chunks, and `<route>.js.nft.json`, the files
// traced for run time.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const SENDER_SOURCE = /(?:^|\/)src\/lib\/agent\/dispatch\.[cm]?[jt]sx?$/;
const CONTACT_SOURCE = /(?:^|\/)src\/app\/api\/contact\//;
const RESEND_PACKAGE = /(?:^|\/)node_modules\/(?:\.pnpm\/resend@[^/]*\/node_modules\/)?resend\//;
const RESEND_LOAD = /["'`]resend(?:\/[^"'`]*)?["'`]/;
const CHUNK_REF = /["'`](server\/chunks\/[^"'`]+?\.js)["'`]/g;

/** The module sources a chunk's source map lists, plain or sectioned. */
function sourcesOf(map) {
  if (Array.isArray(map.sections)) return map.sections.flatMap((section) => sourcesOf(section.map));
  return Array.isArray(map.sources) ? map.sources : [];
}

/**
 * @param {string} nextDir the `.next` directory of a build
 * @param {string} [route] the route's file under `.next/server`, without `.js`
 * @returns {{ failures: string[], chunks: number, sources: number }}
 */
export function agentRouteBuild(nextDir, route = "app/api/agent/route") {
  const failures = [];
  const entry = path.join(nextDir, "server", `${route}.js`);
  if (!existsSync(entry)) {
    return {
      failures: [`no built route at ${path.relative(nextDir, entry)}`],
      chunks: 0,
      sources: 0,
    };
  }
  const chunks = new Set();
  const queue = [];
  const add = (file) => {
    if (chunks.has(file)) return;
    chunks.add(file);
    queue.push(file);
  };
  for (const match of readFileSync(entry, "utf8").matchAll(CHUNK_REF)) {
    add(path.join(nextDir, match[1]));
  }
  const traced = `${entry}.nft.json`;
  if (existsSync(traced)) {
    const { files } = JSON.parse(readFileSync(traced, "utf8"));
    for (const relative of Array.isArray(files) ? files : []) {
      const file = path.resolve(path.dirname(entry), relative);
      const posix = file.split(path.sep).join("/");
      if (RESEND_PACKAGE.test(posix)) failures.push(`traces the resend package (${relative})`);
      if (
        file.startsWith(path.join(nextDir, "server", "chunks") + path.sep) &&
        file.endsWith(".js")
      ) {
        add(file);
      }
    }
  } else {
    failures.push(
      `no ${path.relative(nextDir, traced)}, so the route's run-time files are unknown`,
    );
  }
  if (chunks.size === 0) failures.push("the route names no chunk");

  let routeSourceSeen = false;
  let sourceCount = 0;
  while (queue.length > 0) {
    const chunk = queue.shift();
    const name = path.relative(nextDir, chunk);
    if (!existsSync(chunk)) {
      failures.push(`${name} is named but missing`);
      continue;
    }
    const text = readFileSync(chunk, "utf8");
    for (const match of text.matchAll(CHUNK_REF)) add(path.join(nextDir, match[1]));
    if (RESEND_LOAD.test(text)) failures.push(`${name} loads resend`);
    if (/\bdispatchContact\b/.test(text)) failures.push(`${name} names dispatchContact`);
    const mapFile = `${chunk}.map`;
    if (!existsSync(mapFile)) {
      failures.push(`${name} has no source map, so its modules cannot be listed`);
      continue;
    }
    for (const source of sourcesOf(JSON.parse(readFileSync(mapFile, "utf8")))) {
      sourceCount += 1;
      const posix = decodeURIComponent(String(source)).split("\\").join("/");
      if (posix.endsWith(`src/${route}.ts`)) routeSourceSeen = true;
      if (SENDER_SOURCE.test(posix)) failures.push(`${name} bundles the sender (${source})`);
      if (CONTACT_SOURCE.test(posix))
        failures.push(`${name} bundles the contact route (${source})`);
      if (RESEND_PACKAGE.test(posix)) failures.push(`${name} bundles resend (${source})`);
    }
  }
  if (!routeSourceSeen && chunks.size > 0) {
    failures.push(`no chunk's source map lists src/${route}.ts, so these are not its chunks`);
  }
  return { failures, chunks: chunks.size, sources: sourceCount };
}
