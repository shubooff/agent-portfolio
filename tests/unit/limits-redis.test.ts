import { execFileSync } from "node:child_process";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "redis";
import {
  createLimits,
  epochKey,
  nodeRedisConnector,
  redisStore,
  STORE_IDLE_MS,
  STORE_TIMEOUT_MS,
  type StoreConnection,
  type StoreConnector,
  utcDay,
} from "../../src/lib/agent/limits";

// The limits against a real Redis-compatible server. Opt-in: LIMITS_REDIS_URL must name a throwaway
// store, because this suite runs FLUSHALL on it. LIMITS_REDIS_CONTAINER, a Docker container's name,
// adds a case that restarts it. LIMITS_REDIS_REQUIRED=1 makes a missing URL fail instead of skip,
// so a CI step cannot pass with nothing run.
//   LIMITS_REDIS_URL=redis://127.0.0.1:6379 pnpm exec vitest run tests/unit/limits-redis.test.ts

vi.mock("next/server", () => ({ after: () => {} }));

const URL = process.env.LIMITS_REDIS_URL;
const CONTAINER = process.env.LIMITS_REDIS_CONTAINER;
const REQUIRED = process.env.LIMITS_REDIS_REQUIRED === "1";
const WORST = 4800;
const DAY_TTL_SEC = 2 * 86_400;

it.runIf(REQUIRED)("LIMITS_REDIS_REQUIRED=1 needs LIMITS_REDIS_URL, so the suite runs", () => {
  expect(URL ?? "", "LIMITS_REDIS_REQUIRED=1 is set but LIMITS_REDIS_URL is empty").toMatch(
    /^rediss?:\/\//,
  );
});

describe.skipIf(URL === undefined || URL === "")("limits against a real store", () => {
  const url = URL ?? "";
  let admin = createClient({ url });
  // Every connection the stores under test open, so they can be closed at the end, and the raw
  // replies node-redis handed back for the MULTI and the scripts.
  const opened: StoreConnection[] = [];
  const replies: { kind: "multi" | "eval"; reply: unknown }[] = [];
  const recording: StoreConnector = (target, onError) => {
    const inner = nodeRedisConnector(target, onError);
    opened.push(inner);
    return {
      ...inner,
      addMulti: async (key, by, ttlSec) => {
        const reply = await inner.addMulti(key, by, ttlSec);
        replies.push({ kind: "multi", reply });
        return reply;
      },
      evalScript: async (script, keys, args) => {
        const reply = await inner.evalScript(script, keys, args);
        replies.push({ kind: "eval", reply });
        return reply;
      },
    };
  };

  const AT = Date.UTC(2026, 11, 21, 12, 0, 0);
  const DAY = `agent-portfolio:limits:tokens:{${utcDay(AT)}}`;
  let epochs = 0;
  const limitsOver = (store: ReturnType<typeof redisStore>) =>
    createLimits({
      store,
      dailyTokenBudget: 10 * WORST,
      worstCaseRunTokens: WORST,
      runsPerIpPerDay: null,
      now: () => AT,
      newEpoch: () => `epoch-${String((epochs += 1))}`,
    });
  const counter = async (): Promise<string | null> => admin.get(DAY);

  beforeEach(async () => {
    if (!admin.isOpen) await admin.connect();
    await admin.flushAll();
    replies.length = 0;
  });

  afterAll(() => {
    for (const connection of opened) connection.destroy();
    admin.destroy();
  });

  it("reserves: creates the counter at the first call with its expiry and epoch, and keeps both after", async () => {
    const store = redisStore({ url }, recording);
    expect(await store.reserve(DAY, WORST, DAY_TTL_SEC, "epoch-a")).toEqual({
      value: WORST,
      epoch: "epoch-a",
    });
    // node-redis's reply to the script: an integer as a number, the epoch as a string.
    expect(replies.at(-1)).toEqual({ kind: "eval", reply: [WORST, "epoch-a"] });
    expect(await admin.get(DAY)).toBe(String(WORST));
    expect(await admin.get(epochKey(DAY))).toBe("epoch-a");
    const ttl = await admin.ttl(DAY);
    expect(ttl).toBeGreaterThan(DAY_TTL_SEC - 5);
    expect(ttl).toBeLessThanOrEqual(DAY_TTL_SEC);
    expect(await admin.ttl(epochKey(DAY))).toBeGreaterThan(DAY_TTL_SEC - 5);
    // A later reservation keeps the epoch and the expiry; the candidate it offers is ignored.
    expect(await store.reserve(DAY, WORST, 999, "epoch-b")).toEqual({
      value: 2 * WORST,
      epoch: "epoch-a",
    });
    expect(await admin.ttl(DAY)).toBeGreaterThan(DAY_TTL_SEC - 5);
  });

  it("gives back only in the counter's epoch, at most what it holds, and replies a number", async () => {
    const store = redisStore({ url }, recording);
    await store.reserve(DAY, 100, DAY_TTL_SEC, "epoch-a");
    expect(await store.giveBack(DAY, 40, "epoch-a")).toBe(40);
    expect(replies.at(-1)).toEqual({ kind: "eval", reply: 40 });
    expect(await counter()).toBe("60");
    expect(await store.giveBack(DAY, 60, "epoch-other")).toBe(0);
    expect(await counter()).toBe("60");
    expect(await store.giveBack(DAY, 500, "epoch-a")).toBe(60);
    expect(await counter()).toBe("0");
    expect(await store.giveBack(DAY, 1, "epoch-a")).toBe(0);
    expect(await counter()).toBe("0");
    // A counter that is gone takes nothing, and is not created.
    expect(await store.giveBack("agent-portfolio:limits:tokens:gone", 10, "epoch-a")).toBe(0);
    expect(await admin.exists("agent-portfolio:limits:tokens:gone")).toBe(0);
  });

  it("gives a counter with no epoch key the candidate, without touching its expiry", async () => {
    await admin.set(DAY, "300", { expiration: { type: "EX", value: 1000 } });
    const store = redisStore({ url }, recording);
    expect(await store.reserve(DAY, 100, DAY_TTL_SEC, "epoch-new")).toEqual({
      value: 400,
      epoch: "epoch-new",
    });
    expect(await admin.ttl(DAY)).toBeLessThanOrEqual(1000);
    expect(await admin.get(epochKey(DAY))).toBe("epoch-new");
  });

  it("survives the store emptying itself mid-run (FLUSHALL): never below zero, later runs keep their tokens", async () => {
    const limits = limitsOver(redisStore({ url }, recording));
    const before = await limits.checkLimits({ ip: "203.0.113.7" });
    if (!before.ok) throw new Error("refused");
    await admin.flushAll();
    // Settle with nothing spent, after the counter was lost.
    await limits.settle(before.reservation, 0);
    expect(await counter()).toBeNull();
    const after = await limits.checkLimits({ ip: "198.51.100.9" });
    if (!after.ok) throw new Error("refused");
    expect(after.reservation.epoch).not.toBe(before.reservation.epoch);
    await limits.settle(before.reservation, 0);
    expect(await counter()).toBe(String(WORST));
    await limits.settle(after.reservation, 60);
    expect(await counter()).toBe("60");
  });

  it.skipIf(CONTAINER === undefined || CONTAINER === "")(
    "survives a restart of the store's container between reserve and settle",
    async () => {
      const limits = limitsOver(redisStore({ url }, recording));
      const run = await limits.checkLimits({ ip: "203.0.113.7" });
      if (!run.ok) throw new Error("refused");
      admin.destroy();
      execFileSync("docker", ["restart", CONTAINER ?? ""], { stdio: "ignore" });
      // Wait until the server answers again (a refused connect leaves a client unusable, so each
      // try is a new client).
      for (let tries = 0; ; tries += 1) {
        const probe = createClient({ url, socket: { reconnectStrategy: false } });
        probe.on("error", () => {});
        try {
          await probe.connect();
          admin = probe;
          break;
        } catch (cause) {
          probe.destroy();
          if (tries > 50) throw cause;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      // What the server kept across the restart (the image saves on shutdown by default).
      process.stdout.write(`after restart: counter ${String(await counter())}\n`);
      // The store's socket died with the server; the settle either reaches the new one on a fresh
      // connection or rejects, which the route logs. Whatever the server kept, never below zero.
      const settled = await limits.settle(run.reservation, 0).then(
        () => "settled",
        (cause: unknown) => `rejected (${cause instanceof Error ? cause.name : typeof cause})`,
      );
      const held = await counter();
      process.stdout.write(`settle after restart: ${settled}, counter ${String(held)}\n`);
      expect(held === null || Number(held) >= 0).toBe(true);
      // The next check runs on a fresh connection.
      expect((await limits.checkLimits({ ip: "198.51.100.9" })).ok).toBe(true);
      expect(Number(await counter())).toBeGreaterThanOrEqual(WORST);
    },
    30_000,
  );

  it("closes a connection idle past STORE_IDLE_MS and runs the command on a fresh one", async () => {
    let at = 0;
    const before = opened.length;
    const store = redisStore({ url }, recording, STORE_TIMEOUT_MS, () => at);
    await store.add("agent-portfolio:limits:ip:idle", 1, 600);
    at = STORE_IDLE_MS;
    await store.add("agent-portfolio:limits:ip:idle", 1, 600);
    expect(opened.length - before).toBe(1);
    at = 2 * STORE_IDLE_MS + 1;
    expect(await store.add("agent-portfolio:limits:ip:idle", 1, 600)).toEqual({
      value: 3,
      ttlSec: expect.any(Number),
    });
    expect(opened.length - before).toBe(2);
    expect(opened[before]?.isOpen()).toBe(false);
  });

  it("counts per IP with the MULTI, unchanged: created once with its expiry, never extended", async () => {
    const store = redisStore({ url }, recording);
    const key = "agent-portfolio:limits:ip:0123456789abcdef0123456789abcdef";
    expect(await store.add(key, 1, 600)).toEqual({ value: 1, ttlSec: 600 });
    expect(replies.at(-1)).toEqual({ kind: "multi", reply: ["OK", 1, 600] });
    expect(await store.add(key, 1, 999)).toEqual({ value: 2, ttlSec: expect.any(Number) });
    const second = replies.at(-1)?.reply;
    expect(Array.isArray(second) ? second.slice(0, 2) : second).toEqual([null, 2]);
    expect(await admin.ttl(key)).toBeLessThanOrEqual(600);
  });
});
