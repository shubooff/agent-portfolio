// The limits of `POST /api/agent`: runs per IP in a short window and per UTC day, and output tokens
// per UTC day for everyone together.
//
// The daily budget is reserved, then settled. `checkLimits` adds a run's worst case to the day's
// counter before the run, so runs that start together can never spend more than the budget between
// them. `settleAfterResponse` gives back what the run did not spend.
//
// The day's counter carries an epoch, a random id it gets when it is created. A give-back reaches
// the counter only while the epoch matches: if the store restarted or lost the key, the new counter
// never held the reservation, and giving it back would take tokens that later runs reserved.
//
// The store is Redis. A local development server may run without one and keep the counters in
// memory.

import "server-only";
import { after } from "next/server";
import { createClient } from "redis";
import * as z from "zod";
import { env, liveHost, type LiveHost, type StoreConfig } from "@/env";
import { logError } from "@/lib/agent/log";
import { registry } from "@/lib/content/registry";

/**
 * What one run holds of the day's budget until it is settled. `key` is the counter it was added to,
 * so a run that crosses midnight gives back to the day it took from. A limiter without a budget
 * reserves nothing (`key` and `epoch` are null).
 */
export type Reservation = {
  readonly key: string | null;
  readonly tokens: number;
  readonly epoch: string | null;
};

export type LimitVerdict =
  | { readonly ok: true; readonly reservation: Reservation }
  | {
      readonly ok: false;
      readonly reason: "per-ip" | "per-ip-day" | "daily-budget";
      readonly retryAfterSec: number;
    };

/** What the limits need of a counter store. */
export type LimitStore = {
  /**
   * Adds `by` to the counter at `key` in one atomic step, creating it with an expiry of `ttlSec`
   * when it does not exist. Returns the new value and the seconds to expiry.
   */
  readonly add: (
    key: string,
    by: number,
    ttlSec: number,
  ) => Promise<{ readonly value: number; readonly ttlSec: number }>;
  /**
   * Adds `by` (positive) to the day's counter in one atomic step. A new counter, or one without an
   * epoch, takes `candidate` as its epoch. Returns the new value and the counter's epoch.
   */
  readonly reserve: (
    key: string,
    by: number,
    ttlSec: number,
    candidate: string,
  ) => Promise<{ readonly value: number; readonly epoch: string }>;
  /**
   * Takes up to `by` (positive) off the counter in one atomic step, only while it still has
   * `epoch`, and never below zero. Returns what it took off.
   */
  readonly giveBack: (key: string, by: number, epoch: string) => Promise<number>;
};

// A visitor asking questions by hand does not reach this. Recording every trace can: locally all
// requests share one key, so re-runs within the window get a 429 until it ends or `next dev`
// restarts.
export const PER_IP_MAX_RUNS = 10;
export const PER_IP_WINDOW_SEC = 600;
// Keeps one visitor from using up the day for everyone: at the suggested budget of 100,000 tokens,
// 15 runs cannot reach it even if each one writes the most it can (4,800).
export const PER_IP_MAX_RUNS_PER_DAY = 15;

// The counter outlives its day, so a run that ends just after midnight UTC can still settle.
const DAY_TTL_SEC = 2 * 86_400;
// How long a limit check waits for the store before the route refuses the run.
export const STORE_TIMEOUT_MS = 2_000;
// A connection idle for longer than this is replaced before the next command. Vercel may freeze the
// function between requests, and a socket dropped meanwhile can still read as open, so a command
// sent on it would wait out the whole deadline. 30 s is below common middlebox idle timeouts (60 s
// and more) and keeps a burst of visitors on one connection.
export const STORE_IDLE_MS = 30_000;
const PREFIX = "agent-portfolio:limits";

const AddReplySchema = z.tuple([z.unknown(), z.number().int(), z.number().int()]);
const ReserveReplySchema = z.tuple([z.number().int(), z.string().min(1)]);
const GiveBackReplySchema = z.number().int().nonnegative();

/** Where the store keeps a day counter's epoch. It keeps the counter's hash tag (see `dayKey`). */
export function epochKey(key: string): string {
  return `${key}:epoch`;
}

/**
 * Reserves tokens atomically. KEYS: the counter, its epoch. ARGV: tokens, expiry in seconds, a
 * candidate epoch. Returns the counter's new value and its epoch.
 */
export const RESERVE_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 0 then
  redis.call('SET', KEYS[1], '0', 'EX', ARGV[2])
  redis.call('SET', KEYS[2], ARGV[3], 'EX', ARGV[2])
end
local epoch = redis.call('GET', KEYS[2])
if not epoch then
  epoch = ARGV[3]
  redis.call('SET', KEYS[2], epoch, 'EX', ARGV[2])
end
return { redis.call('INCRBY', KEYS[1], ARGV[1]), epoch }
`;

/**
 * Gives tokens back atomically. KEYS: the counter, its epoch. ARGV: tokens, the reservation's
 * epoch. Returns what it took off.
 */
export const GIVE_BACK_SCRIPT = `
if redis.call('GET', KEYS[2]) ~= ARGV[2] then return 0 end
local held = redis.call('GET', KEYS[1])
if not held then return 0 end
local back = math.min(tonumber(ARGV[1]), tonumber(held))
if back <= 0 then return 0 end
redis.call('DECRBY', KEYS[1], back)
return back
`;

/** One connection to the store, narrowed to the commands the limits send, so a test can fake it. */
export type StoreConnection = {
  /** Connected or connecting. False once the connection has closed for good. */
  readonly isOpen: () => boolean;
  readonly connect: () => Promise<void>;
  /** `SET key 0 NX EX ttl`, `INCRBY key by` and `TTL key` in one MULTI; returns the raw replies. */
  readonly addMulti: (key: string, by: number, ttlSec: number) => Promise<unknown>;
  /** Runs one of this module's scripts atomically and returns the raw reply. */
  readonly evalScript: (
    script: string,
    keys: readonly string[],
    args: readonly string[],
  ) => Promise<unknown>;
  /** Closes the socket at once; whatever still waits on it rejects. */
  readonly destroy: () => void;
};

/** Makes a connection that is not yet open. `onError` hears every error the client emits. */
export type StoreConnector = (url: string, onError: (cause: unknown) => void) => StoreConnection;

/**
 * node-redis without a reconnect loop or an offline queue. A dropped socket closes the client and
 * the next request builds a new one, so a function frozen between requests never wakes to a loop of
 * retries, and a command never waits for a socket that is not there.
 */
export const nodeRedisConnector: StoreConnector = (url, onError) => {
  const client = createClient({
    url,
    disableOfflineQueue: true,
    maintNotifications: "disabled",
    socket: { connectTimeout: STORE_TIMEOUT_MS, reconnectStrategy: false },
  });
  // An EventEmitter without an `error` listener throws, which would take the function down. The
  // failure itself reaches the caller as a rejected command.
  client.on("error", onError);
  return {
    isOpen: () => client.isOpen,
    connect: async () => {
      await client.connect();
    },
    addMulti: (key, by, ttlSec) =>
      client
        .multi()
        .set(key, 0, { condition: "NX", expiration: { type: "EX", value: ttlSec } })
        .incrBy(key, by)
        .ttl(key)
        .exec(),
    evalScript: (script, keys, args) =>
      client.eval(script, { keys: [...keys], arguments: [...args] }),
    destroy: () => {
      client.destroy();
    },
  };
};

type Clock = () => number;

class StoreTimeoutError extends Error {
  override readonly name = "StoreTimeoutError";
}

/**
 * The shared store. One connection per function instance, opened on first use and reused.
 *
 * Each command, its connect included, has `timeoutMs` to answer. Past that the connection is
 * destroyed, because a socket that stopped answering would hold up every later command, and the
 * call rejects, so the route refuses the run. Nothing is retried: every command writes a counter,
 * and a retry after a lost reply would count twice.
 */
export function redisStore(
  config: StoreConfig,
  connector: StoreConnector = nodeRedisConnector,
  timeoutMs: number = STORE_TIMEOUT_MS,
  now: Clock = Date.now,
): LimitStore {
  let connection: StoreConnection | undefined;
  let connected: Promise<void> | undefined;
  // A connection with a command in flight is never idle.
  let lastUsedAt = 0;
  let inFlight = 0;
  const drop = (which: StoreConnection): void => {
    if (connection === which) {
      connection = undefined;
      connected = undefined;
    }
    // A throw here would escape a timer, so it is caught.
    try {
      which.destroy();
    } catch (cause) {
      logError("api/agent", "the limit store's connection could not be closed", cause);
    }
  };
  const open = (): { readonly at: StoreConnection; readonly ready: Promise<void> } => {
    if (connection !== undefined && !connection.isOpen()) drop(connection);
    if (connection !== undefined && inFlight === 0 && now() - lastUsedAt > STORE_IDLE_MS) {
      drop(connection);
    }
    if (connection === undefined || connected === undefined) {
      const fresh = connector(config.url, (cause) => {
        logError("api/agent", "the limit store's connection reported an error", cause);
      });
      connection = fresh;
      inFlight = 0;
      lastUsedAt = now();
      connected = fresh.connect().catch((cause: unknown) => {
        drop(fresh);
        throw cause;
      });
    }
    return { at: connection, ready: connected };
  };
  const run = async <T>(command: (at: StoreConnection) => Promise<T>): Promise<T> => {
    const { at, ready } = open();
    inFlight += 1;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        drop(at);
        reject(new StoreTimeoutError(`the store did not answer in ${String(timeoutMs)} ms`));
      }, timeoutMs);
    });
    const work = (async () => {
      await ready;
      return command(at);
    })();
    try {
      return await Promise.race([work, deadline]);
    } finally {
      clearTimeout(timer);
      if (connection === at) {
        inFlight = Math.max(0, inFlight - 1);
        lastUsedAt = now();
      }
      // Nobody awaits the loser of the race, so its rejection is swallowed here.
      work.catch(() => {});
    }
  };
  return {
    add: async (key, by, ttlSec) => {
      const [, value, ttl] = await run(async (at) =>
        AddReplySchema.parse(await at.addMulti(key, by, ttlSec)),
      );
      return { value, ttlSec: ttl };
    },
    reserve: async (key, by, ttlSec, candidate) => {
      const [value, epoch] = await run(async (at) =>
        ReserveReplySchema.parse(
          await at.evalScript(
            RESERVE_SCRIPT,
            [key, epochKey(key)],
            [String(by), String(ttlSec), candidate],
          ),
        ),
      );
      return { value, epoch };
    },
    giveBack: (key, by, epoch) =>
      run(async (at) =>
        GiveBackReplySchema.parse(
          await at.evalScript(GIVE_BACK_SCRIPT, [key, epochKey(key)], [String(by), epoch]),
        ),
      ),
  };
}

/** This process's counters: correct only where one process is the whole server. */
export function memoryStore(now: Clock = Date.now): LimitStore {
  type Entry = { value: number; expiresAtMs: number; epoch?: string };
  const counters = new Map<string, Entry>();
  const live = (key: string): Entry | undefined => {
    const entry = counters.get(key);
    if (entry !== undefined && entry.expiresAtMs <= now()) {
      counters.delete(key);
      return undefined;
    }
    return entry;
  };
  return {
    add: (key, by, ttlSec) => {
      const entry = live(key) ?? { value: 0, expiresAtMs: now() + ttlSec * 1000 };
      entry.value += by;
      counters.set(key, entry);
      return Promise.resolve({
        value: entry.value,
        ttlSec: Math.ceil((entry.expiresAtMs - now()) / 1000),
      });
    },
    // The same as the two scripts, each in one synchronous step.
    reserve: (key, by, ttlSec, candidate) => {
      const entry = live(key) ?? { value: 0, expiresAtMs: now() + ttlSec * 1000, epoch: candidate };
      entry.epoch ??= candidate;
      entry.value += by;
      counters.set(key, entry);
      return Promise.resolve({ value: entry.value, epoch: entry.epoch });
    },
    giveBack: (key, by, epoch) => {
      const entry = live(key);
      if (entry === undefined || entry.epoch !== epoch) return Promise.resolve(0);
      const back = Math.min(by, entry.value);
      if (back <= 0) return Promise.resolve(0);
      entry.value -= back;
      return Promise.resolve(back);
    },
  };
}

export type LimitsOptions = {
  readonly store: LimitStore;
  // Output tokens a day across all visitors. Null, in local development only, means no daily cap.
  readonly dailyTokenBudget: number | null;
  // What each run reserves before it starts: the most it could spend.
  readonly worstCaseRunTokens: number;
  // Runs a day for each visitor. Null, in local development only, means no such limit.
  readonly runsPerIpPerDay: number | null;
  readonly now?: Clock;
  // Makes an epoch for a new counter; random by default.
  readonly newEpoch?: () => string;
};

export type Limits = {
  readonly checkLimits: (req: { readonly ip: string }) => Promise<LimitVerdict>;
  /** Gives back what a run did not spend of its reservation. `spent` is capped at the reservation. */
  readonly settle: (reservation: Reservation, spent: number) => Promise<void>;
};

const NO_RESERVATION: Reservation = { key: null, tokens: 0, epoch: null };

/** The UTC date of `ms`, such as `2026-01-31`. */
export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Whole seconds from `ms` to the next midnight UTC, at least 1. */
export function secondsToUtcMidnight(ms: number): number {
  const date = new Date(ms);
  const next = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - ms) / 1000));
}

// The store never holds an address in clear. The hash is a pseudonym, not anonymity, because the
// IPv4 space can be enumerated; the key expires with its window. Web Crypto rather than
// `node:crypto` keeps the route free of Node built-ins.
export async function hashedIp(ip: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0"));
  return hex.join("").slice(0, 32);
}

// The day is a hash tag (`{...}`), which `epochKey` keeps, so a clustered store puts both keys in
// one slot. The scripts name both keys, and a cluster refuses that (CROSSSLOT) when the slots
// differ.
export function dayKey(ms: number): string {
  return `${PREFIX}:tokens:{${utcDay(ms)}}`;
}

export function createLimits(options: LimitsOptions): Limits {
  const { store, dailyTokenBudget, worstCaseRunTokens, runsPerIpPerDay } = options;
  const now = options.now ?? Date.now;
  const newEpoch = options.newEpoch ?? (() => crypto.randomUUID());
  const giveBack = async (reservation: Reservation, tokens: number): Promise<void> => {
    if (reservation.key === null || reservation.epoch === null || tokens <= 0) return;
    await store.giveBack(reservation.key, tokens, reservation.epoch);
  };
  return {
    checkLimits: async ({ ip }) => {
      const at = now();
      // The budget comes first, so a resting endpoint does not spend a visitor's per-IP allowance.
      // Each caller sees the counter with every earlier reservation in it, so the reservations kept
      // never pass the budget however many runs start together. A refused reservation counts until
      // it is undone, which can refuse another request near the limit; that fails closed.
      let reservation = NO_RESERVATION;
      if (dailyTokenBudget !== null) {
        const key = dayKey(at);
        const { value, epoch } = await store.reserve(
          key,
          worstCaseRunTokens,
          DAY_TTL_SEC,
          newEpoch(),
        );
        reservation = { key, tokens: worstCaseRunTokens, epoch };
        if (value > dailyTokenBudget) {
          await giveBack(reservation, worstCaseRunTokens);
          return { ok: false, reason: "daily-budget", retryAfterSec: secondsToUtcMidnight(at) };
        }
      }
      const visitor = await hashedIp(ip);
      let counted: { readonly value: number; readonly ttlSec: number };
      let dayIsFull = false;
      try {
        counted = await store.add(`${PREFIX}:ip:${visitor}`, 1, PER_IP_WINDOW_SEC);
        if (runsPerIpPerDay !== null) {
          // A run the short window refuses only reads the visitor's day and does not count in it.
          const run = counted.value > PER_IP_MAX_RUNS ? 0 : 1;
          const key = `${PREFIX}:ip-day:${utcDay(at)}:${visitor}`;
          const today = await store.add(key, run, secondsToUtcMidnight(at));
          dayIsFull = today.value - run >= runsPerIpPerDay;
        }
      } catch (cause) {
        // The run is refused, so its reservation goes back. If that fails too, the store is down
        // and the day only has less budget left.
        await giveBack(reservation, reservation.tokens).catch(() => {});
        throw cause;
      }
      // The day first: when both limits refuse, the longer wait is the true one.
      if (dayIsFull) {
        await giveBack(reservation, reservation.tokens);
        return { ok: false, reason: "per-ip-day", retryAfterSec: secondsToUtcMidnight(at) };
      }
      if (counted.value > PER_IP_MAX_RUNS) {
        await giveBack(reservation, reservation.tokens);
        // A counter without an expiry (-1) or already gone (-2) is a store fault: answer the whole
        // window.
        const wait = counted.ttlSec > 0 ? counted.ttlSec : PER_IP_WINDOW_SEC;
        return { ok: false, reason: "per-ip", retryAfterSec: wait };
      }
      return { ok: true, reservation };
    },
    settle: async (reservation, spent) => {
      // A count that is not a finite, non-negative number is not believed, and the run keeps its
      // whole reservation. The charge never passes what was reserved.
      const charged =
        !Number.isFinite(spent) || spent < 0
          ? reservation.tokens
          : Math.min(reservation.tokens, Math.ceil(spent));
      await giveBack(reservation, reservation.tokens - charged);
    },
  };
}

// The most one run can write: every step at its output cap.
const WORST_CASE_RUN_TOKENS =
  registry.config.model.maxSteps * registry.config.model.maxOutputTokens;

function limitsFor(host: LiveHost): Limits {
  if (host.kind === "off") {
    // The route never asks while live mode is off; if it did, refusing is the safe answer.
    throw new Error(`no limits: live mode is off (${host.reason})`);
  }
  const store =
    host.store !== null
      ? redisStore(host.store)
      : host.kind === "local"
        ? memoryStore()
        : undefined;
  if (store === undefined) throw new Error("no limits: a deployment needs the shared store");
  return createLimits({
    store,
    dailyTokenBudget: host.dailyTokenBudget,
    worstCaseRunTokens: WORST_CASE_RUN_TOKENS,
    // Locally every request shares one key, and recording all the questions needs many runs.
    runsPerIpPerDay: host.kind === "deployed" ? PER_IP_MAX_RUNS_PER_DAY : null,
  });
}

// This server's limiter, built on first use. Module scope is safe here: the environment does not
// change while a process lives, and the limits are meant to be shared by every request.
let current: Limits | undefined;

function limits(): Limits {
  current ??= limitsFor(liveHost(env));
  return current;
}

export function checkLimits(req: { readonly ip: string }): Promise<LimitVerdict> {
  return limits().checkLimits(req);
}

/**
 * Settles `reservation` with what `spent` resolves to (0 when the model was never called). It runs
 * in `after()`, so it happens even when the visitor left, and the response never waits on the
 * store. Call it while the request is being handled. If the store refuses, the run keeps its whole
 * reservation, which costs budget and never money.
 */
export function settleAfterResponse(reservation: Reservation, spent: Promise<number>): void {
  if (reservation.key === null) return;
  after(async () => {
    try {
      await limits().settle(reservation, await spent);
    } catch (cause) {
      logError("api/agent", "a run's usage could not be settled", cause);
    }
  });
}
