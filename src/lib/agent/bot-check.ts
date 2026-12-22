// How `/api/contact` and `/api/agent` read BotID's answer. Both fail closed when the check could
// not run.

// `botid` 1.5.14 does not check the status of Vercel's reply and answers `isHuman: !reply.isBot`,
// so an error body reads as `isHuman: true` with `isBot` undefined. A plain `if (isBot)` would let
// that through, so only both booleans set the right way count as a human.
export type BotVerdict = "human" | "bot" | "unknown";

export function botVerdict(answer: unknown): BotVerdict {
  if (typeof answer !== "object" || answer === null) return "unknown";
  const isBot: unknown = Reflect.get(answer, "isBot");
  const isHuman: unknown = Reflect.get(answer, "isHuman");
  if (isBot === true) return "bot";
  return isBot === false && isHuman === true ? "human" : "unknown";
}

// `botid` 1.5.14 sets no deadline on its fetch and takes no signal, so the route stops waiting
// instead and treats the check as one that could not run. The client's own deadline
// (`CONTACT_POST_TIMEOUT_MS`) is longer than this and the mail provider's together.
export const BOT_CHECK_TIMEOUT_MS = 5_000;

/** `promise`, or a rejection with an error named `TimeoutError` once `ms` have passed. */
export function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`no answer within ${String(ms)} ms`);
      error.name = "TimeoutError";
      reject(error);
    }, ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}
