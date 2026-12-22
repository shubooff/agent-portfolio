import { afterEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import agentConfig from "../sample-site/agent.config";
import * as route from "../../src/app/api/mcp/route";
import { GET, POST } from "../../src/app/api/mcp/route";
import { MCP_BODY_MAX_BYTES } from "../../src/lib/agent/mcp-request";
import { siteVersion } from "../../src/lib/release";
import { registry } from "../../src/lib/content/registry";
import { type ToolName, toolSchemas } from "../../src/lib/schema";

// `/api/mcp` end to end in process, with the JSON-RPC requests an MCP client sends over Streamable
// HTTP.

const URL_ = "http://127.0.0.1/api/mcp";
const PROTOCOL = "2025-06-18";

// What the tests read of an answer; the SDK's own schemas validated it before it was sent.
const RpcSchema = z.object({
  id: z.union([z.number(), z.string(), z.null()]),
  result: z.record(z.string(), z.unknown()).optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});
const ToolListSchema = z.object({
  tools: z.array(
    z.object({
      name: z.string(),
      title: z.string(),
      description: z.string(),
      annotations: z.record(z.string(), z.unknown()),
    }),
  ),
});
const CallSchema = z.object({
  content: z.array(z.object({ type: z.literal("text"), text: z.string() })),
  isError: z.boolean().optional(),
});

function post(body: string, headers: Record<string, string> = {}): Promise<Response> {
  return POST(
    new Request(URL_, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": PROTOCOL,
        ...headers,
      },
      body,
    }),
  );
}

// The SDK answers a POST as one server-sent event holding the JSON-RPC response.
async function rpc(method: string, params?: unknown): Promise<z.infer<typeof RpcSchema>> {
  const response = await post(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  const data = (await response.text()).split("\n").find((line) => line.startsWith("data: "));
  if (data === undefined) throw new Error("no data line in the answer");
  return RpcSchema.parse(JSON.parse(data.slice("data: ".length)));
}

async function call(name: string, args: unknown) {
  const answer = await rpc("tools/call", { name, arguments: args });
  return { answer, result: answer.result === undefined ? null : CallSchema.parse(answer.result) };
}

describe("POST /api/mcp", () => {
  it("initialises with the config's server name and the build's version", async () => {
    const answer = await rpc("initialize", {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: { name: "tests", version: "1" },
    });
    expect(answer.result?.serverInfo).toEqual({
      name: agentConfig.mcp.name,
      version: siteVersion,
    });
  });

  it("lists exactly the registry's served tools, each read-only", async () => {
    const { tools } = ToolListSchema.parse((await rpc("tools/list")).result);
    expect(tools.map((tool) => tool.name)).toEqual(registry.mcpTools);
    for (const tool of tools) expect(tool.annotations.readOnlyHint).toBe(true);
  });

  it("answers a call to each with JSON that parses with the tool's output schema", async () => {
    for (const name of registry.mcpTools) {
      const { result } = await call(name, {});
      const text = result?.content[0]?.text ?? "";
      expect(result?.isError, name).toBeUndefined();
      const json = JSON.parse(text.slice(text.indexOf("\n") + 1));
      expect(toolSchemas[name as ToolName].output.safeParse(json).success, name).toBe(true);
    }
  });

  it("does not know draft_contact or a tool that does not exist", async () => {
    for (const name of ["draft_contact", "inspect_github"]) {
      const { answer, result } = await call(name, { intent: "hire" });
      expect(result).toBeNull();
      expect(answer.error?.message).toMatch(/not found/);
    }
  });

  it("refuses an argument past its schema's cap with the SDK's validation error", async () => {
    const { result } = await call("get_roles", { role: "x".repeat(41) });
    expect(result?.isError).toBe(true);
    expect(result?.content[0]?.text).toMatch(/Input validation error/);
  });

  it("refuses a body over the cap, declared or streamed, before the handler reads it", async () => {
    const big = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", pad: "x".repeat(20_000) });
    expect(big.length).toBeGreaterThan(MCP_BODY_MAX_BYTES);
    const declared = await post(big, { "content-length": String(big.length) });
    expect(declared.status).toBe(413);
    expect(declared.headers.get("cache-control")).toBe("no-store");

    // A chunked body that never ends: the route stops reading just past the cap and cancels it.
    let pulled = 0;
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = new TextEncoder().encode(pulled === 0 ? '{"pad":"' : "x".repeat(512));
        pulled += chunk.byteLength;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    const streamed = await POST(
      new Request(URL_, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: endless,
        duplex: "half",
      } as RequestInit),
    );
    expect(streamed.status).toBe(413);
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThanOrEqual(MCP_BODY_MAX_BYTES + 2048);
  });

  it("opens no stream: a GET is refused", async () => {
    const get = await GET(new Request(URL_, { headers: { accept: "text/event-stream" } }));
    expect(get.status).toBe(405);
    expect(get.headers.get("cache-control")).toBe("no-store");
  });

  // Next.js answers a method the route does not export with a bare 405 that has neither header, so
  // the route exports a handler for each.
  it("refuses PUT, DELETE, PATCH and OPTIONS with a 405 that is no-store and nosniff", async () => {
    const handlers: Record<string, unknown> = route;
    for (const method of ["PUT", "DELETE", "PATCH", "OPTIONS"]) {
      const handler = handlers[method];
      expect(typeof handler, method).toBe("function");
      if (typeof handler !== "function") continue;
      const answer: unknown = await handler(new Request(URL_, { method }));
      if (!(answer instanceof Response)) throw new Error(`${method} did not answer a Response`);
      expect(answer.status, method).toBe(405);
      expect(answer.headers.get("cache-control"), method).toBe("no-store");
      expect(answer.headers.get("x-content-type-options"), method).toBe("nosniff");
    }
  });
});

// The tool list is built once, when the route module loads, so a config that would serve a tool
// with no read implementation, or `draft_contact`, fails the build and not each request.
describe("the route's tool list", () => {
  afterEach(() => {
    vi.doUnmock("@/lib/content/registry");
    vi.resetModules();
  });

  function withServed(names: readonly string[]): void {
    vi.resetModules();
    vi.doMock("@/lib/content/registry", async (importOriginal) => {
      const actual = await importOriginal<typeof import("../../src/lib/content/registry")>();
      return { ...actual, registry: { ...actual.registry, mcpTools: names } };
    });
  }

  it("is built at module load: a tool with no read implementation fails the import", async () => {
    withServed(["get_about", "inspect_github"]);
    await expect(import("../../src/app/api/mcp/route")).rejects.toThrow(/no read implementation/);
  });

  it("is built at module load: draft_contact fails the import", async () => {
    withServed(["draft_contact"]);
    await expect(import("../../src/app/api/mcp/route")).rejects.toThrow(/never served/);
  });
});
