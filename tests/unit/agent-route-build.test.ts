import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { agentRouteBuild } from "../../scripts/agent-route-build.mjs";

// `pnpm check:routes` fails when the built route's chunks, source maps or traced files hold the
// sender, the contact route or the `resend` package. A scratch `.next` in Turbopack's shape proves
// each way it can fail.

const scratch = mkdtempSync(path.join(tmpdir(), "agent-route-build-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

type Build = {
  readonly sources?: readonly string[];
  readonly chunkText?: string;
  readonly traced?: readonly string[];
  readonly map?: boolean;
  readonly lazy?: { readonly sources: readonly string[] };
  // The route's file under `.next/server`, without `.js`; the agent route unless named.
  readonly route?: string;
};

let count = 0;
function build(shape: Build): string {
  count += 1;
  const next = path.join(scratch, String(count), ".next");
  const write = (file: string, text: string): void => {
    mkdirSync(path.dirname(path.join(next, file)), { recursive: true });
    writeFileSync(path.join(next, file), text);
  };
  const chunk = "server/chunks/[root-of-the-server]__abc._.js";
  const route = shape.route ?? "app/api/agent/route";
  write(
    `server/${route}.js`,
    `var R=require("../../../chunks/[turbopack]_runtime.js")("server/${route}.js")\nR.c("${chunk}")\nmodule.exports=R.m(1).exports\n`,
  );
  write(chunk, shape.chunkText ?? "module.exports={a:1};\n");
  const sources = shape.sources ?? ["../../../src/app/api/agent/route.ts", "../../../src/env.ts"];
  if (shape.map !== false) {
    write(`${chunk}.map`, JSON.stringify({ version: 3, sections: [{ map: { sources } }] }));
  }
  const traced = [...(shape.traced ?? []), `../../../chunks/[root-of-the-server]__abc._.js`];
  if (shape.lazy !== undefined) {
    write("server/chunks/lazy._.js", "module.exports={b:2};\n");
    write(
      "server/chunks/lazy._.js.map",
      JSON.stringify({ version: 3, sources: shape.lazy.sources }),
    );
    traced.push("../../../chunks/lazy._.js");
  }
  write(`server/${route}.js.nft.json`, JSON.stringify({ version: 1, files: traced }));
  return next;
}

describe("the built agent route holds no mail client or sender", () => {
  it("passes a build whose chunks bundle only the route's own modules", () => {
    const result = agentRouteBuild(
      build({
        traced: ["../../../../../node_modules/.pnpm/ai@7.1.0/node_modules/ai/dist/index.js"],
      }),
    );
    expect(result.failures).toEqual([]);
    expect(result.chunks).toBe(1);
  });

  it.each<[string, Build]>([
    [
      "the sender in a chunk's sources",
      { sources: ["../../../src/app/api/agent/route.ts", "../../../src/lib/agent/dispatch.ts"] },
    ],
    [
      "the contact route in a chunk's sources",
      { sources: ["../../../src/app/api/agent/route.ts", "../../../src/app/api/contact/route.ts"] },
    ],
    [
      "the resend package bundled",
      {
        sources: [
          "../../../src/app/api/agent/route.ts",
          "../../../node_modules/.pnpm/resend@6.0.0/node_modules/resend/dist/index.mjs",
        ],
      },
    ],
    ["an external require of resend", { chunkText: 'e.x("resend",()=>require("resend"));\n' }],
    ["dispatchContact named in a chunk", { chunkText: "export{dispatchContact};\n" }],
    [
      "the resend package traced",
      {
        traced: ["../../../../../node_modules/.pnpm/resend@6.0.0/node_modules/resend/package.json"],
      },
    ],
    [
      "the sender in a chunk loaded later (traced, not named by the loader)",
      { lazy: { sources: ["../../../src/lib/agent/dispatch.ts"] } },
    ],
    ["a chunk without a source map", { map: false }],
    ["maps that do not list the route itself", { sources: ["../../../src/env.ts"] }],
  ])("fails on %s", (_name, shape) => {
    expect(agentRouteBuild(build(shape)).failures).not.toEqual([]);
  });

  it("fails when there is no built route", () => {
    expect(agentRouteBuild(path.join(scratch, "nothing", ".next")).failures).not.toEqual([]);
  });

  it("does not mistake the RESEND_API_KEY the env module reads for the package", () => {
    const next = build({ chunkText: "RESEND_API_KEY:process.env.RESEND_API_KEY\n" });
    expect(agentRouteBuild(next).failures).toEqual([]);
  });
});

describe("the same check over the MCP server's route", () => {
  const route = "app/api/mcp/route";
  const own = "../../../src/app/api/mcp/route.ts";

  it("passes a build of the MCP route that bundles only its own modules", () => {
    const result = agentRouteBuild(build({ route, sources: [own, "../../../src/env.ts"] }), route);
    expect(result.failures).toEqual([]);
  });

  it("fails one that bundles the sender", () => {
    const result = agentRouteBuild(
      build({ route, sources: [own, "../../../src/lib/agent/dispatch.ts"] }),
      route,
    );
    expect(result.failures.join("\n")).toMatch(/bundles the sender/);
  });

  it("fails when the chunks are another route's", () => {
    const result = agentRouteBuild(build({ route }), route);
    expect(result.failures.join("\n")).toMatch(/src\/app\/api\/mcp\/route\.ts/);
  });
});
