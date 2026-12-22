import { describe, expect, it } from "vitest";
import type { Command } from "@/lib/schema";
import {
  type AskWords,
  commandChips,
  focusesAsk,
  isCommandText,
  knownQuestion,
  liveModeOn,
  liveNotice,
  matchCommand,
  settledNotice,
  readSubmission,
  retryMinutes,
  runInProgress,
  type SlashKey,
  typedName,
  withSlash,
} from "@/lib/ui/ask";
import { AgentConfigSchema } from "@/lib/schema";
import { config } from "./helpers/schema-fixtures";
import realConfig from "../sample-site/agent.config";

// The ask box's pure rules: what a submission is, which command a text runs, which command chips it
// shows, and which keys focus the box.

const commands: readonly Command[] = realConfig.commands;
const names = (list: readonly Command[]): string[] => list.map((command) => command.name);

describe("commands as typed", () => {
  it("a command is text that starts with a slash, leading spaces aside", () => {
    expect(isCommandText("/help")).toBe(true);
    expect(isCommandText("  /help")).toBe(true);
    expect(isCommandText("help /")).toBe(false);
    expect(isCommandText("")).toBe(false);
  });

  it("the typed name is the first word, lower case, without its slash", () => {
    expect(typedName("/WhoAmI now please")).toBe("whoami");
    expect(typedName("  /stack")).toBe("stack");
    expect(typedName("/")).toBe("");
  });
});

describe("knownQuestion", () => {
  const questions = [
    { id: "story", text: "What is Robin's story?" },
    { id: "work", text: "What kind of work has Robin done?" },
  ];

  it.each([
    "What is Robin's story?",
    "what is robin’s story",
    "  What is  Robin's story ?? ",
    "WHAT IS ROBIN'S STORY.",
  ])("finds the recorded run of a suggested question typed by hand: %s", (typed) => {
    expect(knownQuestion(typed, questions)).toBe("story");
  });

  it.each(["What is Robin's story in short?", "story", "?", ""])(
    "leaves any other question to the live agent: %s",
    (typed) => {
      expect(knownQuestion(typed, questions)).toBeNull();
    },
  );
});

describe("matchCommand", () => {
  it("an exact name runs its command, whatever the case and whatever follows a space", () => {
    for (const command of commands) {
      expect(matchCommand(`/${command.name}`, commands)).toEqual({ kind: "run", command });
      expect(matchCommand(`/${command.name.toUpperCase()} extra`, commands)).toEqual({
        kind: "run",
        command,
      });
    }
  });

  it("a unique prefix runs its command: /wh runs /whoami", () => {
    const match = matchCommand("/wh", commands);
    expect(match.kind === "run" ? match.command.name : null).toBe("whoami");
    const h = matchCommand("/h", commands);
    expect(h.kind === "run" ? h.command.name : null).toBe("help");
    const re = matchCommand("/re", commands);
    expect(re.kind === "run" ? re.command.name : null).toBe("replay");
  });

  it("a prefix several commands share, a bare slash, and one none starts with are unknown", () => {
    // /r is /rules and /replay.
    expect(matchCommand("/r", commands)).toEqual({ kind: "unknown" });
    expect(matchCommand("/", commands)).toEqual({ kind: "unknown" });
    expect(matchCommand("/x", commands)).toEqual({ kind: "unknown" });
    expect(matchCommand("/whoamix", commands)).toEqual({ kind: "unknown" });
  });

  it("works on any config's list, not only the real one", () => {
    const match = matchCommand("/ru", config.commands);
    expect(match.kind === "run" ? match.command.name : null).toBe("rules");
  });
});

describe("commandChips", () => {
  it("a bare slash shows every command, in the config's order", () => {
    expect(names(commandChips("/", commands))).toEqual(names(commands));
  });

  it("a prefix filters them; one that none starts with shows none", () => {
    expect(names(commandChips("/r", commands))).toEqual(["rules", "replay"]);
    expect(names(commandChips("/WH", commands))).toEqual(["whoami"]);
    expect(commandChips("/x", commands)).toEqual([]);
  });
});

describe("readSubmission", () => {
  it("an empty or whitespace-only box submits nothing", () => {
    expect(readSubmission("", commands)).toEqual({ kind: "empty" });
    expect(readSubmission("   \t", commands)).toEqual({ kind: "empty" });
  });

  it("a slash runs the command matching, anything else is a question", () => {
    expect(readSubmission(" /help ", commands)).toMatchObject({
      kind: "command",
      match: { kind: "run" },
    });
    expect(readSubmission("/x", commands)).toEqual({
      kind: "command",
      match: { kind: "unknown" },
    });
    expect(readSubmission("  what does he build? ", commands)).toEqual({
      kind: "question",
      prompt: "what does he build?",
    });
  });
});

describe("runInProgress", () => {
  it("is true while a run plays or waits for approval", () => {
    expect(runInProgress("running")).toBe(true);
    expect(runInProgress("awaiting-approval")).toBe(true);
    expect(runInProgress("idle")).toBe(false);
    expect(runInProgress("finished")).toBe(false);
    expect(runInProgress("error")).toBe(false);
  });
});

describe("focusesAsk", () => {
  const key = (fields: Partial<SlashKey> = {}): SlashKey => ({
    key: "/",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    defaultPrevented: false,
    isComposing: false,
    ...fields,
  });

  it("a slash outside a text field focuses the box; Shift is not read", () => {
    // `/` is Shift+7 on a German layout: the key is `/` whatever Shift did.
    expect(focusesAsk({ ...key(), shiftKey: true } as SlashKey, false)).toBe(true);
  });

  it("never from a text field, with Control, Meta or Alt, while composing, or once claimed", () => {
    expect(focusesAsk(key(), true)).toBe(false);
    expect(focusesAsk(key({ ctrlKey: true }), false)).toBe(false);
    expect(focusesAsk(key({ metaKey: true }), false)).toBe(false);
    expect(focusesAsk(key({ altKey: true }), false)).toBe(false);
    expect(focusesAsk(key({ isComposing: true }), false)).toBe(false);
    expect(focusesAsk(key({ defaultPrevented: true }), false)).toBe(false);
    expect(focusesAsk(key({ key: "?" }), false)).toBe(false);
  });

  it("the slash arrives at the box's start unless its text is already a command", () => {
    expect(withSlash("")).toBe("/");
    expect(withSlash("help")).toBe("/help");
    expect(withSlash("/he")).toBe("/he");
  });
});

// What the box says when a live question did not become a run, or played with lines that were not
// events. Every word is the config's; every figure is the response's.
describe("liveModeOn", () => {
  it("is the config's flag, either value, where the build has no state route", () => {
    expect(liveModeOn(true, false, "")).toBe(true);
    expect(liveModeOn(false, false, "")).toBe(false);
    // Without the flag the address is never read.
    expect(liveModeOn(false, false, "?live=on")).toBe(false);
    expect(liveModeOn(true, false, "?live=off")).toBe(true);
  });

  it("in a build with the state route, ?live=on and ?live=off stand in for the flag", () => {
    expect(liveModeOn(false, true, "")).toBe(false);
    expect(liveModeOn(true, true, "")).toBe(true);
    expect(liveModeOn(false, true, "?live=on")).toBe(true);
    expect(liveModeOn(false, true, "?state=answer&live=on")).toBe(true);
    expect(liveModeOn(true, true, "?live=off")).toBe(false);
    expect(liveModeOn(true, true, "?state=answer&live=off")).toBe(false);
    expect(liveModeOn(false, true, "?live=off")).toBe(false);
    expect(liveModeOn(true, true, "?live=on")).toBe(true);
    // Any other value leaves the flag as it is.
    expect(liveModeOn(true, true, "?live=yes")).toBe(true);
    expect(liveModeOn(false, true, "?live=yes")).toBe(false);
  });

  it("the committed config has live prompts on", () => {
    expect(realConfig.features.livePrompts).toBe(true);
  });
});

describe("liveNotice", () => {
  const words: AskWords = {
    liveOff: realConfig.ui.ask.liveOff,
    live: realConfig.ui.ask.live,
  };
  const live = words.live;
  const refused = (
    refusal: {
      error: "live-off" | "bad-json" | "bad-request" | "resting" | "rate-limited";
      field?: string;
    } | null,
    status: number | null,
    retryAfterSec: number | null = null,
  ) =>
    liveNotice(
      {
        kind: "refused",
        refusal: refusal === null ? null : { ...refusal, message: "The server's own words." },
        status,
        retryAfterSec,
      },
      words,
    );

  it("says nothing for a cancelled question or a run whose every line was an event", () => {
    expect(liveNotice({ kind: "cancelled" }, words)).toBeNull();
    expect(liveNotice({ kind: "played", outcome: "ended", dropped: 0 }, words)).toBeNull();
    expect(liveNotice({ kind: "played", outcome: "cut", dropped: 0 }, words)).toBeNull();
  });

  it("a second question while one is in flight is busy, until that question ends", () => {
    expect(liveNotice({ kind: "busy" }, words)).toEqual({ text: live.busy, lasts: "question" });
  });

  it("a live-off answer reads as the live-off hint", () => {
    expect(refused({ error: "live-off" }, 503)).toEqual({ text: words.liveOff, lasts: "box" });
  });

  it("resting says live mode is resting and the chips still play", () => {
    expect(refused({ error: "resting" }, 200)).toEqual({ text: live.resting, lasts: "box" });
  });

  it("rate-limited names the minutes Retry-After gave, rounded up, or none without it", () => {
    expect(refused({ error: "rate-limited" }, 429, 241)?.text).toBe(
      live.rateLimited.replace("{minutes}", "5"),
    );
    expect(refused({ error: "rate-limited" }, 429, 0)?.text).toBe(
      live.rateLimited.replace("{minutes}", "1"),
    );
    expect(refused({ error: "rate-limited" }, 429, null)?.text).toBe(live.rateLimitedLater);
    // The daily limit: hours are not worth naming in minutes.
    expect(refused({ error: "rate-limited" }, 429, 3601)?.text).toBe(live.rateLimitedLater);
  });

  it("a bad request is the config's words with the status and the field the server named", () => {
    expect(refused({ error: "bad-request", field: "prompt" }, 400)?.text).toBe(
      `${live.refused} (HTTP 400, prompt).`,
    );
    expect(refused({ error: "bad-json" }, 400)?.text).toBe(`${live.refused} (HTTP 400).`);
    expect(refused({ error: "bad-request", field: "bot" }, 403)?.text).toBe(
      `${live.refused} (HTTP 403, bot).`,
    );
  });

  it("no server reached, or an answer it cannot read, never invents a reason", () => {
    expect(refused(null, null)).toEqual({ text: live.unreachable, lasts: "box" });
    expect(refused(null, 502)?.text).toBe(`${live.unreadable} (HTTP 502).`);
  });

  it("a run with lines that were not events says how many, until a newer run", () => {
    expect(liveNotice({ kind: "played", outcome: "ended", dropped: 2 }, words)).toEqual({
      text: live.dropped.replace("{count}", "2"),
      lasts: "run",
    });
  });

  it("never shows the server's own message", () => {
    for (const error of [
      "live-off",
      "resting",
      "rate-limited",
      "bad-json",
      "bad-request",
    ] as const) {
      expect(refused({ error }, 400)?.text).not.toContain("The server's own words.");
    }
  });
});

// A refusal belongs to the question it answered, so it shows only while the box still holds that
// question. The busy and dropped notices are not about the box's text and are kept.
describe("settledNotice", () => {
  const words: AskWords = { liveOff: realConfig.ui.ask.liveOff, live: realConfig.ui.ask.live };
  const live = words.live;
  const limited = {
    kind: "refused",
    refusal: { error: "rate-limited", message: "Too many." },
    status: 429,
    retryAfterSec: 241,
  } as const;
  const asked = "What has he built?";

  it("shows a refusal while the box holds the question, its spaces aside", () => {
    expect(settledNotice(limited, words, asked, `  ${asked} `)?.text).toBe(
      live.rateLimited.replace("{minutes}", "5"),
    );
  });

  it("drops a refusal once the box holds another question, or was edited, or emptied", () => {
    expect(settledNotice(limited, words, asked, "And what else?")).toBeNull();
    expect(settledNotice(limited, words, asked, `${asked}!`)).toBeNull();
    expect(settledNotice(limited, words, asked, "")).toBeNull();
    const unreachable = {
      kind: "refused",
      refusal: null,
      status: null,
      retryAfterSec: null,
    } as const;
    expect(settledNotice(unreachable, words, asked, "other")).toBeNull();
  });

  it("keeps what is not about the box's text: busy, and a run's dropped lines", () => {
    expect(settledNotice({ kind: "busy" }, words, asked, "other")).toEqual({
      text: live.busy,
      lasts: "question",
    });
    expect(
      settledNotice({ kind: "played", outcome: "ended", dropped: 1 }, words, asked, ""),
    ).toEqual({ text: live.dropped.replace("{count}", "1"), lasts: "run" });
  });
});

describe("retryMinutes", () => {
  it("rounds up, and never says under a minute", () => {
    expect(retryMinutes(0)).toBe(1);
    expect(retryMinutes(59)).toBe(1);
    expect(retryMinutes(60)).toBe(1);
    expect(retryMinutes(61)).toBe(2);
    expect(retryMinutes(600)).toBe(10);
  });
});

describe("the live notices' placeholders", () => {
  it("each filled sentence must hold its placeholder exactly once", () => {
    const withLive = (live: Record<string, string>) =>
      AgentConfigSchema.safeParse({
        ...config,
        ui: { ...config.ui, ask: { ...config.ui.ask, live: { ...config.ui.ask.live, ...live } } },
      }).success;
    expect(withLive({})).toBe(true);
    expect(withLive({ rateLimited: "Try again soon." })).toBe(false);
    expect(withLive({ rateLimited: "{minutes} and {minutes}" })).toBe(false);
    expect(withLive({ dropped: "Some lines were left out." })).toBe(false);
  });
});
