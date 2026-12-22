import "server-only";
import { env, isLocalDevelopment } from "@/env";
import {
  hashedIp,
  type LimitStore,
  memoryStore,
  redisStore,
  secondsToUtcMidnight,
  utcDay,
} from "./limits";
import { clientKey } from "./request-guard";

// How often `/api/contact` may send: a few messages per visitor, in a short window and in a day, and
// a daily total that keeps a flood from many addresses out of the inbox.

export const CONTACT_PER_IP = 3;
export const CONTACT_WINDOW_SEC = 600;
// One visitor cannot use up the daily total.
export const CONTACT_PER_IP_PER_DAY = 5;
export const CONTACT_PER_DAY = 50;
const PREFIX = "agent-portfolio:contact";

export type ContactLimit =
  | { readonly ok: true }
  // `unavailable`: the limit cannot be counted, so nothing may be sent.
  | {
      readonly ok: false;
      readonly reason: "limited" | "unavailable";
      readonly retryAfterSec: number;
    };

const UNAVAILABLE: ContactLimit = { ok: false, reason: "unavailable", retryAfterSec: 60 };

// Built on first use. A deployment without Redis has no store: Vercel runs many processes, and a
// count held in one of them limits nothing.
let current: LimitStore | null | undefined;

function store(): LimitStore | null {
  if (current === undefined) {
    if (env.REDIS_URL !== undefined && !isLocalDevelopment(env)) {
      current = redisStore({ url: env.REDIS_URL });
    } else {
      current = isLocalDevelopment(env) ? memoryStore() : null;
    }
  }
  return current;
}

/** Counts one message about to be sent. Rejects when the store does not answer. */
export async function countContact(request: Request, now = Date.now()): Promise<ContactLimit> {
  const counters = store();
  const key = clientKey(request, isLocalDevelopment(env) ? "local" : "deployed");
  if (counters === null || key === null) return UNAVAILABLE;

  const visitor = await hashedIp(key);
  const day = utcDay(now);
  const untilMidnight = secondsToUtcMidnight(now);
  const tomorrow: ContactLimit = {
    ok: false,
    reason: "limited",
    retryAfterSec: untilMidnight,
  };

  const mine = await counters.add(`${PREFIX}:ip:${visitor}`, 1, CONTACT_WINDOW_SEC);
  if (mine.value > CONTACT_PER_IP) {
    return { ok: false, reason: "limited", retryAfterSec: Math.max(1, mine.ttlSec) };
  }
  const mineToday = await counters.add(`${PREFIX}:ip-day:${day}:${visitor}`, 1, untilMidnight);
  if (mineToday.value > CONTACT_PER_IP_PER_DAY) return tomorrow;
  const today = await counters.add(`${PREFIX}:day:${day}`, 1, untilMidnight);
  return today.value > CONTACT_PER_DAY ? tomorrow : { ok: true };
}
