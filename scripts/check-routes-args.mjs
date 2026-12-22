// The arguments of `pnpm check:routes`, kept apart so the tests can read them without a build.

/** The port the check's server listens on when no `--port` is given. */
export const DEFAULT_PORT = 3150;

/**
 * @param {readonly string[]} args `process.argv.slice(2)`
 * @returns {{ ok: true, build: boolean, port: number } | { ok: false, error: string }}
 */
export function parseRouteArgs(args) {
  let build = false;
  let port = DEFAULT_PORT;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--build") {
      build = true;
      continue;
    }
    let value;
    if (arg === "--port") {
      value = args[index + 1];
      index += 1;
    } else if (arg.startsWith("--port=")) value = arg.slice("--port=".length);
    else return { ok: false, error: `check:routes: unknown argument ${arg}` };
    const number = /^\d+$/.test(value ?? "") ? Number(value) : Number.NaN;
    if (!Number.isInteger(number) || number < 1 || number > 65_535) {
      return {
        ok: false,
        error: `check:routes: --port needs a port number, not ${JSON.stringify(value ?? null)}`,
      };
    }
    port = number;
  }
  return { ok: true, build, port };
}
