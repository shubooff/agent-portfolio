// Server only: importing this file from a client module is a build error, so no server variable's
// name or value reaches the browser bundle. Next.js resolves `server-only` itself, without the
// package. A client component gets what it needs from here as a prop.
import "server-only";
import * as z from "zod";

const onOff = z.enum(["on", "off"]);

// `CONTACT_TO` is the only place a recipient comes from. It is optional so that a deployment
// without it still serves every other route; `dispatchContact()` refuses to send while it is
// absent.
const ServerEnvSchema = z.strictObject({
  LIVE_AGENT: onOff.default("off"),
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  CONTACT_TO: z.email().optional(),
  RESEND_API_KEY: z.string().min(1).optional(),
  // Whether `/api/contact` may send at all. While off, it answers a labelled mock even with a key.
  // While on, a deployment needs `REDIS_URL` too: `contact-limit.ts` counts the messages there, and
  // refuses to send when it cannot.
  CONTACT_SEND: onOff.default("off"),
  // The shared limit store: a standard Redis URL with its password inside. A failed parse names the
  // variable and never its value.
  REDIS_URL: z.url({ protocol: /^rediss?$/ }).optional(),
  LIVE_DAILY_TOKEN_BUDGET: z.coerce.number().int().positive().optional(),
  VERCEL_ENV: z.enum(["development", "preview", "production"]).optional(),
  VERCEL_URL: z.string().min(1).optional(),
  // Read by `isLocalDevelopment()` and `liveHost()`. Next.js sets `NODE_ENV` and Vercel sets
  // `VERCEL`. Any value is accepted here, so an unexpected one fails those guards and not the
  // table.
  VERCEL: z.string().min(1).optional(),
  NODE_ENV: z.string().min(1).optional(),
  // Never set this. `botid/server` reads it and would send the deployment's OIDC token to the URL
  // it names. It is listed so that the routes can refuse to run their bot check while it is set.
  OVERRIDE_BOTID_SERVER_URL: z.string().min(1).optional(),
  // Never set this. `resend` reads it and would log whole provider errors, which can quote
  // addresses. It is listed so that `dispatchContact()` can refuse to build a client while it is
  // set.
  RESEND_DEBUG: z.string().min(1).optional(),
});

const PublicEnvSchema = z.strictObject({
  NEXT_PUBLIC_SITE_ORIGIN: z.url(),
  NEXT_PUBLIC_E2E: z.literal("1").optional(),
});

export type ServerEnv = z.infer<typeof ServerEnvSchema>;
export type PublicEnv = z.infer<typeof PublicEnvSchema>;

type Source = Readonly<Record<string, string | undefined>>;

// A blank line in a copied .env file (`RESEND_API_KEY=`) arrives as "", which means "not set".
function drop(source: Source): Source {
  return Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined && value !== ""),
  );
}

// `fields` holds the names of the failing variables and nothing of their values, so a route may log
// it. Routes do not log the message.
export class EnvError extends Error {
  override readonly name = "EnvError";
  readonly fields: readonly string[];

  constructor(table: "server" | "public", error: z.ZodError) {
    super(`Invalid ${table} environment:\n${z.prettifyError(error)}`);
    const paths = error.issues.map((issue) =>
      issue.path.length === 0 ? `(${table} table)` : issue.path.map(String).join("."),
    );
    this.fields = [...new Set(paths)];
  }
}

export function parseServerEnv(source: Source): ServerEnv {
  const parsed = ServerEnvSchema.safeParse(drop(source));
  // The message starts "Invalid server environment". `pnpm check:routes` looks for that text in the
  // client build, and in this file, so keep it written out here.
  if (!parsed.success) throw new EnvError("server", parsed.error);
  return Object.freeze(parsed.data);
}

export function parsePublicEnv(source: Source): PublicEnv {
  const parsed = PublicEnvSchema.safeParse(drop(source));
  if (!parsed.success) throw new EnvError("public", parsed.error);
  return Object.freeze(parsed.data);
}

const serverSource: Source = {
  LIVE_AGENT: process.env.LIVE_AGENT,
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
  CONTACT_TO: process.env.CONTACT_TO,
  RESEND_API_KEY: process.env.RESEND_API_KEY,
  CONTACT_SEND: process.env.CONTACT_SEND,
  REDIS_URL: process.env.REDIS_URL,
  LIVE_DAILY_TOKEN_BUDGET: process.env.LIVE_DAILY_TOKEN_BUDGET,
  VERCEL_ENV: process.env.VERCEL_ENV,
  VERCEL_URL: process.env.VERCEL_URL,
  VERCEL: process.env.VERCEL,
  NODE_ENV: process.env.NODE_ENV,
  OVERRIDE_BOTID_SERVER_URL: process.env.OVERRIDE_BOTID_SERVER_URL,
  RESEND_DEBUG: process.env.RESEND_DEBUG,
};

// Next.js inlines these at build time, which works only when each one is written out in full.
const publicSource: Source = {
  NEXT_PUBLIC_SITE_ORIGIN: process.env.NEXT_PUBLIC_SITE_ORIGIN,
  NEXT_PUBLIC_E2E: process.env.NEXT_PUBLIC_E2E,
};

// Parses on the first read rather than at import, so a build needs no environment. That first read
// still checks the whole table, so a misconfigured deployment fails on its first request instead of
// running half-configured.
function onFirstRead<T extends object>(keys: readonly (keyof T)[], parse: () => T): T {
  let parsed: T | undefined;
  const target = {} as T;
  for (const key of keys) {
    Object.defineProperty(target, key, {
      enumerable: true,
      get: () => (parsed ??= parse())[key],
    });
  }
  return Object.freeze(target);
}

// Turns on the test-only routes, `/?state=` and `/e2e/states`. Read on its own because going
// through `publicEnv` would make every build require the site origin.
export const e2e: boolean = process.env.NEXT_PUBLIC_E2E === "1";

// The site's origin, or null when it is unset or blank: the page then leaves out what needs it
// instead of printing a guessed host. A value that is set but is not an http(s) URL throws, so a
// misconfigured deployment fails its build.
export function parseSiteOrigin(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (trimmed === undefined || trimmed === "") return null;
  const url = new URL(parsePublicEnv({ NEXT_PUBLIC_SITE_ORIGIN: trimmed }).NEXT_PUBLIC_SITE_ORIGIN);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Invalid public environment: NEXT_PUBLIC_SITE_ORIGIN must be an http(s) URL");
  }
  return url.origin;
}

// The configured origin, or else the production domain, which Vercel sets on every build. Server
// only: the browser never sees the second variable.
export function siteOrigin(
  configured = publicSource.NEXT_PUBLIC_SITE_ORIGIN,
  vercelDomain = process.env.VERCEL_PROJECT_PRODUCTION_URL,
): string | null {
  const origin = parseSiteOrigin(configured);
  if (origin !== null || !vercelDomain) return origin;
  return parseSiteOrigin(`https://${vercelDomain}`);
}

/**
 * Whether this is `next dev` on a developer's machine. It fails closed: on Vercel, under
 * `next start`, in a test runner or with `NODE_ENV` unset the answer is false. The bot check's
 * development bypass depends on it.
 */
export function isLocalDevelopment(
  source: Pick<ServerEnv, "NODE_ENV" | "VERCEL" | "VERCEL_ENV">,
): boolean {
  return (
    source.NODE_ENV === "development" &&
    source.VERCEL === undefined &&
    source.VERCEL_ENV === undefined
  );
}

export type StoreConfig = { readonly url: string };

/**
 * Where a live model call may run, and with which limits. This is an allow-list and fails closed:
 * any case not named here is `off`.
 *
 * - `local`: the switch is on and this is a local development server. One process is the whole
 *   server, so in-memory limits are correct when there is no store.
 * - `deployed`: the switch is on in a production deployment on Vercel, with a store and a daily
 *   budget. There is no in-memory fallback, because Vercel serves one deployment from many
 *   processes and a limit held in one of them limits nothing.
 *
 * A preview is never `deployed`: its URL is unlisted, not protected.
 */
export type LiveHost =
  | {
      readonly kind: "local";
      readonly store: StoreConfig | null;
      readonly dailyTokenBudget: number | null;
    }
  | { readonly kind: "deployed"; readonly store: StoreConfig; readonly dailyTokenBudget: number }
  | { readonly kind: "off"; readonly reason: LiveOffReason };

export type LiveOffReason =
  | "switch-off"
  | "not-local-or-production"
  | "store-missing"
  | "store-not-redis"
  | "budget-missing";

type LiveHostSource = Pick<
  ServerEnv,
  "LIVE_AGENT" | "NODE_ENV" | "VERCEL" | "VERCEL_ENV" | "REDIS_URL" | "LIVE_DAILY_TOKEN_BUDGET"
>;

// The table has already refused any other scheme. The guard checks again, because an allow-list
// must not depend on who parsed its input.
function storeOf(source: LiveHostSource): StoreConfig | "missing" | "not-redis" {
  const url = source.REDIS_URL;
  if (url === undefined) return "missing";
  const protocol = URL.canParse(url) ? new URL(url).protocol : "";
  if (protocol !== "redis:" && protocol !== "rediss:") return "not-redis";
  return { url };
}

export function liveHost(source: LiveHostSource): LiveHost {
  if (source.LIVE_AGENT !== "on") return { kind: "off", reason: "switch-off" };
  const store = storeOf(source);
  if (store === "not-redis") return { kind: "off", reason: "store-not-redis" };
  if (isLocalDevelopment(source)) {
    // Without a budget, a local run ignores the store: a URL copied from production would add to
    // production's daily count without ever being stopped by it.
    const budget = source.LIVE_DAILY_TOKEN_BUDGET ?? null;
    return {
      kind: "local",
      store: store === "missing" || budget === null ? null : store,
      dailyTokenBudget: budget,
    };
  }
  const production =
    source.VERCEL !== undefined &&
    source.VERCEL_ENV === "production" &&
    source.NODE_ENV === "production";
  if (!production) return { kind: "off", reason: "not-local-or-production" };
  if (store === "missing") return { kind: "off", reason: "store-missing" };
  const budget = source.LIVE_DAILY_TOKEN_BUDGET;
  if (budget === undefined) return { kind: "off", reason: "budget-missing" };
  return { kind: "deployed", store, dailyTokenBudget: budget };
}

export const env: ServerEnv = onFirstRead(
  Object.keys(ServerEnvSchema.shape) as readonly (keyof ServerEnv)[],
  () => parseServerEnv(serverSource),
);

export const publicEnv: PublicEnv = onFirstRead(
  Object.keys(PublicEnvSchema.shape) as readonly (keyof PublicEnv)[],
  () => parsePublicEnv(publicSource),
);
