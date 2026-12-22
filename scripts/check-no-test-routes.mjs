// Checks that a build made without NEXT_PUBLIC_E2E serves no test-only route and leaks nothing
// private into the browser's files. It reads the existing .next/. `--build` builds first, and
// `--port <n>` moves the server it starts.
//
// It reads Next.js build output, whose layout can change between versions. If it fails right after a
// Next.js upgrade, check the parsing in agent-route-build.mjs and server-name-leaks.mjs first.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { agentRouteBuild } from "./agent-route-build.mjs";
import { moduleUrl, registerTsHooks } from "./node-registry.mjs";
import { parseRouteArgs } from "./check-routes-args.mjs";
import { ENV_MODULE_MARKER, serverNameLeaksIn, walk } from "./server-name-leaks.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..");
const next = path.join(repoRoot, "node_modules", ".bin", "next");
const nextDir = path.join(repoRoot, ".next");
const parsed = parseRouteArgs(process.argv.slice(2));
if (!parsed.ok) {
  console.error(parsed.error);
  console.error("usage: check:routes [--build] [--port <n> | --port=<n>]");
  process.exit(2);
}
const { build, port } = parsed;

// Text that only a test page holds, and the folder the fixtures live in.
const PAGE_MARKERS = ["component states", 'data-testid="states"', "tests/fixtures/"];
const FLAG_ON = 'NEXT_PUBLIC_E2E:"1"';

const failures = [];
function check(ok, what) {
  if (ok) console.log(`  ok    ${what}`);
  else {
    console.error(`  FAIL  ${what}`);
    failures.push(what);
  }
}

/**
 * The routes under src/app/e2e/, pages and route handlers alike.
 *
 * A dynamic segment is filled with `probe`, a real fixture's name. A made-up name would answer 404
 * with or without the flag check, so the assertion could never fail.
 */
function testOnlyRoutes(probe) {
  const root = path.join(repoRoot, "src", "app", "e2e");
  if (!existsSync(root) || !statSync(root).isDirectory()) return [];
  const routes = walk(root)
    .filter((file) => /[\\/](page\.tsx|route\.ts)$/.test(file))
    .map((file) => `/${path.relative(path.join(repoRoot, "src", "app"), path.dirname(file))}`)
    .map((route) => route.split(path.sep).join("/"));
  const dynamic = routes.filter((route) => /\[[^\]]+\]/.test(route));
  if (dynamic.length > 0 && probe === undefined) {
    throw new Error(
      `no fixture in tests/fixtures/ to probe ${dynamic.join(", ")} with; a made-up name proves nothing`,
    );
  }
  return routes.map((route) => route.replaceAll(/\[[^\]]+\]/g, probe ?? "")).sort();
}

/** The server variables `src/env.ts` reads: every `process.env.NAME` that is not `NEXT_PUBLIC_*`. */
function serverVariableNames() {
  const text = readFileSync(path.join(repoRoot, "src", "env.ts"), "utf8");
  // The leak check looks for this marker. If the module lost it, that check would pass for nothing.
  check(
    text.includes(ENV_MODULE_MARKER),
    `src/env.ts still holds the marker check:routes looks for (${ENV_MODULE_MARKER})`,
  );
  const names = new Set();
  for (const [, name] of text.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) {
    if (!name.startsWith("NEXT_PUBLIC_")) names.add(name);
  }
  return [...names].sort();
}

/** The fixture traces' names, `fit-run` for `tests/fixtures/fit-run.json`. */
function fixtureNames() {
  const dir = path.join(repoRoot, "tests", "fixtures");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
    .sort();
}

function grepFiles(dir, needles) {
  const hits = [];
  for (const file of walk(dir)) {
    const text = readFileSync(file, "latin1");
    for (const needle of needles) {
      if (text.includes(needle)) hits.push(`${path.relative(repoRoot, file)} holds ${needle}`);
    }
  }
  return hits;
}

async function serves(routes) {
  const base = `http://127.0.0.1:${port}`;
  // Something already answering on the port, such as an old `next start`, would be checked in place
  // of this build.
  const stale = await fetch(base).then(
    () => true,
    () => false,
  );
  if (stale) throw new Error(`${base} already answers; stop that server and run again`);
  const server = spawn(next, ["start", "--port", String(port)], {
    cwd: repoRoot,
    env: { ...process.env, NEXT_PUBLIC_E2E: undefined },
    stdio: ["ignore", "ignore", "inherit"],
  });
  // A crash is reported at once instead of after the full wait below.
  let exited = null;
  server.on("exit", (code, signal) => {
    exited = signal ?? `code ${code}`;
  });
  try {
    const deadline = Date.now() + 60_000;
    for (;;) {
      if (exited !== null) throw new Error(`next start exited (${exited}) before it answered`);
      if (Date.now() > deadline) throw new Error(`next start did not answer on ${base}`);
      try {
        await fetch(base);
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    // If `/` is not 200, the server is wrong and every 404 below would prove nothing.
    const home = await fetch(base);
    const homeBody = await home.text();
    check(home.status === 200, "GET / answers 200 (the build is being served)");
    // `/` is prerendered, so without the flag a query string must change nothing a visitor
    // receives.
    const state = await fetch(`${base}/?state=answer`);
    const stateBody = await state.text();
    check(
      state.status === 200 && stateBody === homeBody,
      `GET /?state=answer serves the same page as / (was ${state.status}, ${
        stateBody === homeBody ? "same" : "different"
      } body)`,
    );
    // `?live=on` works only when the server passes `testSwitch: true` to the ask box. The props are
    // serialized into the page, so it must say false, and must say it: a renamed prop would pass
    // unseen.
    const switches = [...homeBody.matchAll(/testSwitch\\?":(true|false)/g)].map(
      (match) => match[1],
    );
    check(
      switches.length > 0 && switches.every((value) => value === "false"),
      `the page tells the ask box it has no ?live=on switch (testSwitch ${
        switches.length === 0 ? "not found" : switches.join(", ")
      })`,
    );
    for (const value of ["on", "off"]) {
      const live = await fetch(`${base}/?live=${value}`);
      const liveBody = await live.text();
      check(
        live.status === 200 && liveBody === homeBody,
        `GET /?live=${value} serves the same page as / (was ${live.status}, ${
          liveBody === homeBody ? "same" : "different"
        } body)`,
      );
    }
    for (const route of routes) {
      const response = await fetch(`${base}${route}`);
      const body = await response.text();
      check(response.status === 404, `GET ${route} answers 404 (was ${response.status})`);
      check(
        !PAGE_MARKERS.some((marker) => body.includes(marker)),
        `GET ${route} serves none of the page's own markers`,
      );
    }
  } finally {
    server.kill("SIGTERM");
  }
}

if (process.env.NEXT_PUBLIC_E2E !== undefined) {
  console.error(
    `check:routes: NEXT_PUBLIC_E2E is set to ${JSON.stringify(process.env.NEXT_PUBLIC_E2E)} in this process. ` +
      "This check only means something over a build made without it; unset it and run again.",
  );
  process.exit(2);
}

if (build) {
  console.log("check:routes: next build, without NEXT_PUBLIC_E2E");
  const env = { ...process.env };
  delete env.NEXT_PUBLIC_E2E;
  const run = spawnSync(next, ["build"], { cwd: repoRoot, env, stdio: "inherit" });
  if (run.status !== 0) {
    console.error("check:routes: the build failed, so nothing below was checked.");
    process.exit(1);
  }
} else if (!existsSync(nextDir)) {
  console.error("check:routes: no .next/ to check. Run `pnpm build` first, or pass --build.");
  process.exit(2);
}

const fixtures = fixtureNames();
const routes = testOnlyRoutes(fixtures[0]);
console.log(`check:routes: ${routes.length} test-only route(s): ${routes.join(", ") || "none"}`);

check(
  grepFiles(path.join(nextDir, "static"), [FLAG_ON]).length === 0 &&
    grepFiles(path.join(nextDir, "server"), [FLAG_ON]).length === 0,
  `NEXT_PUBLIC_E2E is not inlined as on (no ${FLAG_ON} in .next/)`,
);

for (const route of routes) {
  const meta = path.join(nextDir, "server", "app", `${route.replace(/^\//, "")}.meta`);
  if (!existsSync(meta)) {
    // A dynamic route has no prerender metadata, so its 404 is checked against the running server
    // below.
    console.log(`  note  ${route} is dynamic: no prerender metadata, checked by its response`);
    continue;
  }
  const status = JSON.parse(readFileSync(meta, "utf8")).status;
  check(status === 404, `${route} is prerendered with status 404 (was ${JSON.stringify(status)})`);
}

const leaked = grepFiles(path.join(nextDir, "static"), [...PAGE_MARKERS, ...fixtures]);
check(
  leaked.length === 0,
  `no test-only page marker, fixture path or fixture name (${fixtures.length}) in .next/static/ (${leaked.join("; ")})`,
);

const serverNames = serverVariableNames();
const exposed = serverNameLeaksIn(path.join(nextDir, "static"), serverNames, repoRoot);
check(
  serverNames.length > 0 && exposed.length === 0,
  `no server variable (${serverNames.length} read by src/env.ts) read, keyed or inlined in .next/static/, and not the env module (${exposed.join("; ")})`,
);

// Only server code may read agent.config.ts. A client module that imported it would ship a private
// repository's address to every visitor.
{
  registerTsHooks();
  const { default: config } = await import(moduleUrl("agent.config.ts"));
  const { url, visibility } = config.repository;
  const bare = url.replace(/^https:\/\//, "");
  if (visibility === "private") {
    const shipped = grepFiles(path.join(nextDir, "static"), [bare]);
    check(
      shipped.length === 0,
      `the private repository's address (${bare}) is in no file under .next/static/ (${shipped.join("; ")})`,
    );
  } else {
    console.log(`  note  the repository is public: its address may be in .next/static/`);
  }
}

// The agent must not be able to send email, so its built route may hold no mail client or sender.
{
  const agent = agentRouteBuild(nextDir);
  check(
    agent.failures.length === 0,
    `POST /api/agent's build loads no resend and no contact sender (${agent.chunks} chunk(s), ${agent.sources} source(s)${
      agent.failures.length > 0 ? `: ${agent.failures.join("; ")}` : ""
    })`,
  );
  // The MCP route is public and only reads, so the same holds for it.
  const mcp = agentRouteBuild(nextDir, "app/api/mcp/route");
  check(
    mcp.failures.length === 0,
    `/api/mcp's build loads no resend and no contact sender (${mcp.chunks} chunk(s), ${mcp.sources} source(s)${
      mcp.failures.length > 0 ? `: ${mcp.failures.join("; ")}` : ""
    })`,
  );
}

await serves(routes);

if (failures.length > 0) {
  console.error(`\ncheck:routes: ${failures.length} failure(s).`);
  process.exit(1);
}

console.log(
  "\ncheck:routes: the test-only routes answer 404, /?state=answer, /?live=on and /?live=off serve the plain page, the ask box has no live switch, the flag is not inlined as on, no page marker, fixture, server variable or private repository address reaches .next/static/, and neither the agent route's build nor the MCP route's holds a mail client or sender.",
);
