import { NextRequest } from "next/server";
import type { AppRouteHandlers } from "next/dist/server/route-modules/app-route/module";
import { autoImplementMethods } from "next/dist/server/route-modules/app-route/helpers/auto-implement-methods";
import { HTTP_METHODS, type HTTP_METHOD } from "next/dist/server/web/http";
import { afterEach, describe, expect, it, vi } from "vitest";

// Next.js answers a method a route does not export by itself, without `no-store` or `nosniff`.
// `autoImplementMethods` is the framework's own helper for that, so calling a module through it
// catches a route that leaves a method to the framework.

type Module = Readonly<Record<string, unknown>>;

function frameworkHandlers(route: Module): Record<HTTP_METHOD, (request: NextRequest) => unknown> {
  const userland: AppRouteHandlers = {};
  for (const method of HTTP_METHODS) {
    const handler = route[method];
    if (typeof handler === "function") {
      userland[method] = (request, context): unknown => handler(request, context);
    }
  }
  const methods = autoImplementMethods(userland);
  const params = Promise.resolve({});
  const out: Partial<Record<HTTP_METHOD, (request: NextRequest) => unknown>> = {};
  for (const method of HTTP_METHODS) {
    out[method] = (request) => methods[method](request, { params });
  }
  return out as Record<HTTP_METHOD, (request: NextRequest) => unknown>;
}

async function answer(route: Module, url: string, method: HTTP_METHOD): Promise<Response> {
  const result: unknown = await frameworkHandlers(route)[method](
    new NextRequest(url, {
      method,
      headers: {
        Origin: "https://evil.example",
        "Access-Control-Request-Method": "POST",
        "Content-Type": "text/plain",
      },
    }),
  );
  if (!(result instanceof Response)) throw new Error(`${method} did not answer a Response`);
  return result;
}

const NOT_POST = HTTP_METHODS.filter((method) => method !== "POST");

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each([
  ["/api/agent", "http://127.0.0.1:3000/api/agent", () => import("../../src/app/api/agent/route")],
  [
    "/api/contact",
    "http://127.0.0.1:3000/api/contact",
    () => import("../../src/app/api/contact/route"),
  ],
  ["/api/mcp", "http://127.0.0.1:3000/api/mcp", () => import("../../src/app/api/mcp/route")],
])("%s answers every method but POST with a 405", (_name, url, load) => {
  it.each(NOT_POST)("%s is a 405 with Allow: POST, no-store and nosniff", async (method) => {
    vi.stubGlobal("fetch", () => Promise.reject(new Error("no network in this suite")));
    const route: Module = await load();
    const response = await answer(route, url, method);
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    // A preflight from another origin is still refused: nothing grants it.
    for (const name of response.headers.keys()) expect(name).not.toMatch(/^access-control-/);
  });
});
