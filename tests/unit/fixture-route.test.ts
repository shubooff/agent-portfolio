import { afterEach, describe, expect, it, vi } from "vitest";
import { fixture } from "./helpers/runs";

// The build half, that a normal build serves the 404 and ships no fixture, is `pnpm check:routes`.

const flags = vi.hoisted(() => ({ e2e: true }));

vi.mock("@/env", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    get e2e(): boolean {
      return flags.e2e;
    },
  };
});

// Files the disk does not hold, for the cases a committed fixture must never be: broken JSON and a
// shape that is not a trace. Every other name reads the real file.
const planted = vi.hoisted(() => new Map<string, string>());

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const readFile = (file: string, encoding: "utf8"): Promise<string> => {
    const name = file.split(/[\\/]/).at(-1) ?? "";
    const text = planted.get(name);
    return text === undefined ? actual.readFile(file, encoding) : Promise.resolve(text);
  };
  return { ...actual, readFile, default: { ...actual, readFile } };
});

const { GET, dynamic } = await import("@/app/e2e/fixtures/[name]/route");

function get(name: string): Promise<Response> {
  return GET(new Request(`http://localhost/e2e/fixtures/${name}`), {
    params: Promise.resolve({ name }),
  });
}

afterEach(() => {
  flags.e2e = true;
  planted.clear();
});

describe("/e2e/fixtures/<name>", () => {
  it("is dynamic: nothing is enumerated at build time", () => {
    expect(dynamic).toBe("force-dynamic");
  });

  it("answers a fixture as its parsed trace", async () => {
    const response = await get("fit-run");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(fixture("fit-run"));
  });

  it.each(["../package", "Fit-run", "fit_run", "fit-run.json", "", "-x"])(
    "refuses %j as a name before it touches the disk",
    async (name) => {
      expect((await get(name)).status).toBe(400);
    },
  );

  it("a name with no file is a 404", async () => {
    expect((await get("no-such-run")).status).toBe(404);
  });

  it("a fixture file with broken JSON is a 422, not a 404", async () => {
    planted.set("zz-broken.json", '{"version":2,');
    const response = await get("zz-broken");
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "fixture 'zz-broken' is not valid JSON" });
  });

  it("a fixture file that parses but is not a trace is a 422", async () => {
    planted.set("zz-shape.json", '{"version":2}');
    const response = await get("zz-shape");
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "fixture 'zz-shape' is not a valid trace" });
  });

  it("without the flag every request is a 404 with no body", async () => {
    flags.e2e = false;
    const response = await get("fit-run");
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
  });
});
