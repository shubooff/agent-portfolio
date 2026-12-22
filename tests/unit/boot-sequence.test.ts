import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSequence } from "@/components/shell/boot-sequence";
import {
  ASSEMBLY_ELEMENTS,
  BOOT_KEY,
  BOOT_MARK,
  WELCOME_ATTRIBUTE,
  assemblyMs,
  holdEndsAt,
  lineAt,
} from "@/lib/boot";
import { tokens } from "@/lib/motion/tokens";
import { initialState } from "@/lib/run/state";
import { type UiFields, initialUi } from "@/lib/ui/store";

// The boot overlay's sequence, driven without a DOM: the globals it touches are stubbed with only
// what it reads, and the timers are Vitest's fake ones.

const LINES = 10;

let attribute: string | null;
let welcomes: boolean;
let storage: Map<string, string>;
let ui: UiFields;

function stubPage(boot: string | null): void {
  attribute = boot;
  welcomes = false;
  storage = new Map();
  ui = initialUi();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("document", {
    documentElement: {
      getAttribute: (name: string) => (name === "data-boot" ? attribute : null),
      hasAttribute: (name: string) => name === WELCOME_ATTRIBUTE && welcomes,
      setAttribute: (name: string, value: string) => {
        if (name === "data-boot") attribute = value;
      },
      removeAttribute: (name: string) => {
        if (name === "data-boot") attribute = null;
        if (name === WELCOME_ATTRIBUTE) welcomes = false;
      },
    },
  });
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, value);
    },
  });
  // A desktop width, so the welcome would open, and no reduced motion.
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("min-width") }));
}

// A key whose `timeStamp` (milliseconds since the page's time origin, as a browser gives it) is
// `at`: older or newer than the moment the sequence started.
function keyAt(at: number, type = "keydown"): Event {
  const event = new Event(type);
  Object.defineProperty(event, "timeStamp", { value: at });
  return event;
}

// How many times the sequence stopped the live question in flight.
let stops: number;

function sequence(
  getRun: Parameters<typeof createSequence>[0]["getRun"] = initialState,
): ReturnType<typeof createSequence> {
  return createSequence({
    lines: LINES,
    setUi: (fields) => {
      ui = { ...ui, ...fields };
    },
    getUi: () => ui,
    getRun,
    stopLive: () => {
      stops += 1;
    },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  stops = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the boot sequence", () => {
  it("plays to its end on a first visit: assemble, then nothing, the key set and the welcome open", () => {
    stubPage("");
    const boot = sequence();
    boot.mount();
    expect(attribute).toBe("play");
    expect(boot.view().phase).toBe("play");
    vi.advanceTimersByTime(holdEndsAt(LINES));
    expect(attribute).toBe("assemble");
    expect(storage.get(BOOT_KEY)).toBe("1");
    vi.advanceTimersByTime(assemblyMs(ASSEMBLY_ELEMENTS));
    expect(attribute).toBeNull();
    expect(boot.view().phase).toBe("off");
    expect(ui.bootSeen).toBe(true);
    expect(ui.drawerOpen).toBe(true);
  });
});

// The boot is on screen from the first paint, before hydration. A key pressed then makes React
// hydrate the page inside that key's own dispatch, so the sequence starts after the key's
// `timeStamp`. Only a replay ignores a key older than itself: the one that asked for it.
describe("a key during the boot", () => {
  it("skips the first boot even when the key is older than the island's mount", () => {
    stubPage("");
    const boot = sequence();
    const before = performance.now();
    vi.advanceTimersByTime(40);
    boot.mount();
    expect(boot.view().phase).toBe("play");
    boot.skip(keyAt(before));
    expect(boot.view()).toEqual({ phase: "fade", shown: LINES });
    expect(attribute).toBe("assemble");
    expect(storage.get(BOOT_KEY)).toBe("1");
    expect(ui.bootSeen).toBe(true);
  });

  it("skips the first boot at any line", () => {
    stubPage("");
    const boot = sequence();
    boot.mount();
    vi.advanceTimersByTime(lineAt(4));
    boot.skip(keyAt(performance.now()));
    expect(boot.view().phase).toBe("fade");
  });

  it("ignores the key that asked for a replay, and takes the next one", () => {
    stubPage(null);
    const boot = sequence();
    boot.mount();
    const asked = performance.now();
    vi.advanceTimersByTime(5);
    boot.replay();
    expect(boot.view().phase).toBe("play");
    boot.skip(keyAt(asked));
    expect(boot.view().phase).toBe("play");
    vi.advanceTimersByTime(lineAt(1));
    boot.skip(keyAt(performance.now()));
    expect(boot.view().phase).toBe("fade");
  });

  it("resumes a development double mount with the same rule as the first boot", () => {
    stubPage("");
    const boot = sequence();
    const before = performance.now();
    vi.advanceTimersByTime(40);
    boot.mount()();
    boot.mount();
    boot.skip(keyAt(before));
    expect(boot.view().phase).toBe("fade");
  });
});

// A cleanup before the sequence ends leaves <html> as its end would: the board shows and the boot
// is marked seen.
describe("an unmount before the sequence ends", () => {
  it("during play clears data-boot, sets the key and marks the boot seen", async () => {
    stubPage("");
    const boot = sequence();
    const cleanup = boot.mount();
    vi.advanceTimersByTime(lineAt(3));
    expect(boot.view()).toEqual({ phase: "play", shown: 4 });
    cleanup();
    expect(attribute).toBeNull();
    expect(ui.bootSeen).toBe(true);
    // The key follows a microtask later, unless the same instance mounts again first.
    await Promise.resolve();
    expect(storage.get(BOOT_KEY)).toBe("1");
    expect(ui.bootSeen).toBe(true);
    expect(boot.view().phase).toBe("off");
    // No timer is left to move the attribute again or to open the drawer.
    vi.advanceTimersByTime(holdEndsAt(LINES) + assemblyMs(ASSEMBLY_ELEMENTS));
    expect(attribute).toBeNull();
    expect(ui.drawerOpen).toBe(false);
  });

  it("during the assembly clears data-boot and leaves the boot seen", () => {
    stubPage("");
    const boot = sequence();
    const cleanup = boot.mount();
    vi.advanceTimersByTime(holdEndsAt(LINES) + tokens.duration["boot-fade"] / 2);
    expect(attribute).toBe("assemble");
    expect(boot.view().phase).toBe("fade");
    cleanup();
    expect(attribute).toBeNull();
    expect(storage.get(BOOT_KEY)).toBe("1");
    expect(ui.bootSeen).toBe(true);
    expect(boot.view().phase).toBe("off");
    vi.advanceTimersByTime(assemblyMs(ASSEMBLY_ELEMENTS));
    expect(attribute).toBeNull();
    expect(ui.drawerOpen).toBe(false);
  });

  // The overlay is `off` from `boot-fade` on, but the assembly runs until `assemblyMs`. A cut
  // anywhere before that must leave no `data-boot` behind.
  const FADE = tokens.duration["boot-fade"];
  const ASSEMBLY = assemblyMs(ASSEMBLY_ELEMENTS);
  const HOLD = holdEndsAt(LINES);
  const cuts: readonly (readonly [string, number])[] = [
    ["at the first frame", 0],
    ["as the first line shows", lineAt(0)],
    ["as the last line shows", lineAt(LINES - 1)],
    ["just before the hold ends", HOLD - 1],
    ["as the fade starts", HOLD],
    ["just before the overlay is off", HOLD + FADE - 1],
    ["as the overlay is off", HOLD + FADE],
    ["650 ms into the assembly", HOLD + 650],
    ["just before the assembly ends", HOLD + ASSEMBLY - 1],
  ];
  it.each(cuts)("cut %s (%i ms) leaves no data-boot and the boot seen", async (_, at) => {
    stubPage("");
    const boot = sequence();
    const cleanup = boot.mount();
    vi.advanceTimersByTime(at);
    expect(attribute).not.toBeNull();
    cleanup();
    await Promise.resolve();
    expect(attribute).toBeNull();
    expect(storage.get(BOOT_KEY)).toBe("1");
    expect(ui.bootSeen).toBe(true);
    expect(boot.view().phase).toBe("off");
    vi.advanceTimersByTime(10_000);
    expect(attribute).toBeNull();
    expect(ui.drawerOpen).toBe(false);
    // A new island afterwards shows the board.
    const next = sequence();
    next.mount();
    expect(next.view().phase).toBe("off");
    expect(attribute).toBeNull();
  });

  it("after the sequence has ended changes nothing", () => {
    stubPage("");
    const boot = sequence();
    const cleanup = boot.mount();
    vi.advanceTimersByTime(HOLD + ASSEMBLY);
    expect(attribute).toBeNull();
    expect(ui.drawerOpen).toBe(true);
    cleanup();
    expect(attribute).toBeNull();
    expect(ui.drawerOpen).toBe(true);
    expect(ui.bootSeen).toBe(true);
  });

  it("during a still replay marks the boot seen and leaves <html> alone", () => {
    stubPage(null);
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const boot = sequence();
    const cleanup = boot.mount();
    boot.replay();
    expect(boot.view().phase).toBe("still");
    expect(ui.bootSeen).toBe(false);
    cleanup();
    expect(ui.bootSeen).toBe(true);
    expect(boot.view().phase).toBe("off");
    expect(attribute).toBeNull();
  });

  it("leaves the state route's held frame as it is", () => {
    stubPage("hold");
    const boot = sequence();
    const cleanup = boot.mount();
    cleanup();
    expect(attribute).toBe("hold");
    expect(storage.has(BOOT_KEY)).toBe(false);
    // React's development double mount shows the frame again.
    boot.mount();
    expect(boot.view().phase).toBe("hold");
  });

  it("lets a new island that mounts afterwards show the board, not the boot", () => {
    stubPage("");
    const first = sequence();
    const cleanup = first.mount();
    vi.advanceTimersByTime(lineAt(2));
    cleanup();
    const second = sequence();
    second.mount();
    expect(second.view().phase).toBe("off");
    expect(attribute).toBeNull();
    expect(ui.bootSeen).toBe(true);
  });
});

// React's Strict Mode in development runs an effect, its cleanup and the effect again on the same
// instance, so the same sequence object. The boot still plays, once and to its end.
describe("a development double mount", () => {
  it("plays the boot from the start, to its end", () => {
    stubPage("");
    const boot = sequence();
    const cleanup = boot.mount();
    cleanup();
    boot.mount();
    expect(attribute).toBe("play");
    expect(boot.view()).toEqual({ phase: "play", shown: 0 });
    expect(ui.bootSeen).toBe(false);
    vi.advanceTimersByTime(lineAt(LINES - 1));
    expect(boot.view()).toEqual({ phase: "play", shown: LINES });
    vi.advanceTimersByTime(holdEndsAt(LINES) - lineAt(LINES - 1));
    expect(attribute).toBe("assemble");
    vi.advanceTimersByTime(assemblyMs(ASSEMBLY_ELEMENTS));
    expect(attribute).toBeNull();
    expect(storage.get(BOOT_KEY)).toBe("1");
    expect(ui.bootSeen).toBe(true);
    expect(ui.drawerOpen).toBe(true);
  });

  // The synthetic cleanup between the two mounts is no cut, so it leaves the once-per-tab key
  // unset. The key is set when the boot ends, as in production.
  it("leaves the key unset until the boot ends", async () => {
    stubPage("");
    const boot = sequence();
    const cleanup = boot.mount();
    cleanup();
    boot.mount();
    await Promise.resolve();
    await Promise.resolve();
    expect(storage.has(BOOT_KEY)).toBe(false);
    vi.advanceTimersByTime(holdEndsAt(LINES) - 1);
    await Promise.resolve();
    expect(storage.has(BOOT_KEY)).toBe(false);
    expect(attribute).toBe("play");
    vi.advanceTimersByTime(1);
    expect(storage.get(BOOT_KEY)).toBe("1");
    expect(attribute).toBe("assemble");
  });

  it("still sets the key at a real cut after the double mount", async () => {
    stubPage("");
    const boot = sequence();
    boot.mount()();
    const cleanup = boot.mount();
    vi.advanceTimersByTime(lineAt(2));
    cleanup();
    await Promise.resolve();
    expect(storage.get(BOOT_KEY)).toBe("1");
    expect(attribute).toBeNull();
    expect(ui.bootSeen).toBe(true);
  });

  it("on a page whose key is set shows the board both times", () => {
    stubPage(null);
    const boot = sequence();
    const cleanup = boot.mount();
    cleanup();
    boot.mount();
    expect(boot.view().phase).toBe("off");
    expect(attribute).toBeNull();
    expect(ui.bootSeen).toBe(true);
  });
});

// A replay that starts stops the live question still waiting for the server, so its run never plays
// over the boot. A refused replay stops nothing.
describe("a replay and the live question in flight", () => {
  it("a replay that plays stops it, before the boot shows", () => {
    stubPage(null);
    const boot = sequence();
    boot.mount();
    boot.replay();
    expect(boot.view().phase).toBe("play");
    expect(stops).toBe(1);
  });

  it("a still replay under reduced motion stops it too", () => {
    stubPage(null);
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }));
    const boot = sequence();
    boot.mount();
    boot.replay();
    expect(boot.view().phase).toBe("still");
    expect(stops).toBe(1);
  });

  it("a replay refused while a run is in progress, or while the boot shows, stops nothing", () => {
    stubPage(null);
    const running = sequence(() => ({ ...initialState(), status: "running" }));
    running.mount();
    running.replay();
    expect(running.view().phase).toBe("off");
    const showing = sequence();
    showing.mount();
    showing.replay();
    showing.replay();
    expect(stops).toBe(1);
  });
});

// The overlay is on screen before the island is. The wait counts, so a slow phone is not kept behind
// it for a second more.
describe("an island that takes over late", () => {
  function lateBy(ms: number): ReturnType<typeof sequence> {
    stubPage("");
    const start = performance.now();
    vi.advanceTimersByTime(ms);
    vi.spyOn(performance, "getEntriesByName").mockReturnValue([
      { name: BOOT_MARK, startTime: start } as PerformanceEntry,
    ]);
    const boot = sequence();
    boot.mount();
    return boot;
  }

  it("shows the lines that are due at once and still ends on time", () => {
    const boot = lateBy(500);
    vi.advanceTimersByTime(0);
    expect(boot.view().shown).toBe(
      Array.from({ length: LINES }, (_, index) => lineAt(index)).filter((at) => at <= 500).length,
    );
    vi.advanceTimersByTime(holdEndsAt(LINES) - 501);
    expect(boot.view().phase).toBe("play");
    vi.advanceTimersByTime(1);
    expect(boot.view().phase).toBe("fade");
  });

  it("holds the last line for boot-hold, however late it is", () => {
    const boot = lateBy(holdEndsAt(LINES) + 50);
    vi.advanceTimersByTime(tokens.duration["boot-hold"] - 1);
    expect(boot.view()).toEqual({ phase: "play", shown: LINES });
    vi.advanceTimersByTime(1);
    expect(boot.view().phase).toBe("fade");
  });

  it("does not shorten a replay", () => {
    stubPage(null);
    vi.spyOn(performance, "getEntriesByName").mockReturnValue([
      { name: BOOT_MARK, startTime: performance.now() } as PerformanceEntry,
    ]);
    const boot = sequence();
    boot.mount();
    vi.advanceTimersByTime(5000);
    boot.replay();
    vi.advanceTimersByTime(holdEndsAt(LINES) - 1);
    expect(boot.view().phase).toBe("play");
  });
});

describe("scrolling", () => {
  it("skips a first visit's boot", () => {
    for (const type of ["wheel", "touchmove"]) {
      stubPage("");
      const boot = sequence();
      boot.mount();
      boot.skip(keyAt(performance.now(), type));
      expect(boot.view().phase, type).toBe("fade");
    }
  });

  // The wheel or trackpad may still be running down when the visitor asks for the replay.
  it("never skips a replay, which a key still does", () => {
    stubPage(null);
    const boot = sequence();
    boot.mount();
    boot.replay();
    vi.advanceTimersByTime(20);
    boot.skip(keyAt(performance.now(), "wheel"));
    boot.skip(keyAt(performance.now(), "touchmove"));
    expect(boot.view().phase).toBe("play");
    boot.skip(keyAt(performance.now()));
    expect(boot.view().phase).toBe("fade");
  });

  it("leaves the still list of a replay under reduced motion, which a key closes", () => {
    stubPage(null);
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const boot = sequence();
    boot.mount();
    boot.replay();
    expect(boot.view().phase).toBe("still");
    boot.skip(keyAt(performance.now(), "wheel"));
    expect(boot.view().phase).toBe("still");
    boot.skip(keyAt(performance.now()));
    expect(boot.view().phase).toBe("off");
  });
});

describe("a first visit that opens without the boot", () => {
  it("still opens the welcome, once, and counts as seen", () => {
    stubPage(null);
    welcomes = true;
    const boot = sequence();
    boot.mount();
    expect(boot.view().phase).toBe("off");
    expect(ui.drawerOpen).toBe(true);
    expect(storage.get(BOOT_KEY)).toBe("1");
    expect(welcomes).toBe(false);
  });

  it("leaves the drawer closed on every other visit", () => {
    stubPage(null);
    sequence().mount();
    expect(ui.drawerOpen).toBe(false);
    expect(storage.has(BOOT_KEY)).toBe(false);
  });
});
