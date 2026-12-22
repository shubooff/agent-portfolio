import {
  ASSEMBLY_ELEMENTS,
  BOOT_FRAME,
  BOOT_KEY,
  BOOT_MARK,
  WELCOME_ATTRIBUTE,
  assemblyMs,
  holdEndsAt,
  leftOf,
  lineAt,
} from "@/lib/boot";
import { tokens } from "@/lib/motion/tokens";
import type { RunState } from "@/lib/run/state";
import type { UiFields } from "@/lib/ui/store";

// The boot overlay's phases, timers and <html> attribute, kept out of the island so unit tests can
// drive them without a DOM. `BootOverlay` describes the phases.

export type Phase = "off" | "play" | "fade" | "hold" | "still";

export type View = { readonly phase: Phase; readonly shown: number };

export const OFF: View = { phase: "off", shown: 0 };

// Remembers that this tab has seen the boot.
function markSeen(): void {
  try {
    sessionStorage.setItem(BOOT_KEY, "1");
  } catch {
    // Storage refused: the boot plays again next time, which is harmless.
  }
}

// How long the overlay had been on screen when the island took over, in milliseconds.
function waited(): number {
  const mark = performance.getEntriesByName(BOOT_MARK)[0];
  return mark === undefined ? 0 : performance.now() - mark.startTime;
}

function reducedMotion(): boolean {
  return matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function setBoot(value: string | null): void {
  const root = document.documentElement;
  if (value === null) root.removeAttribute("data-boot");
  else root.setAttribute("data-boot", value);
}

export type Deps = {
  readonly lines: number;
  readonly setUi: (fields: Partial<UiFields>) => void;
  readonly getUi: () => UiFields;
  readonly getRun: () => RunState;
  // Stops the live question in flight. A replay calls it first, so an accepted live run never plays
  // over the boot.
  readonly stopLive: () => void;
};

// The island reads the view through `useSyncExternalStore`, whose server snapshot is `off`, so
// hydration matches the server's HTML.
export function createSequence(deps: Deps): {
  readonly subscribe: (listener: () => void) => () => void;
  readonly view: () => View;
  readonly mount: () => () => void;
  readonly replay: () => void;
  readonly skip: (event: Event) => void;
} {
  let view: View = OFF;
  let timers: number[] = [];
  // The oldest key, click or scroll that may skip the sequence, by `event.timeStamp`. A replay sets
  // it to its own start, so the click that asked for it never also skips it. The first boot accepts
  // every key, because a key pressed before hydration makes React hydrate, and mount the island, inside
  // that key's own dispatch.
  let skipsFrom = Number.NEGATIVE_INFINITY;
  // Whether the last cleanup cut a playing sequence short. React's Strict Mode runs the mount
  // effect, its cleanup and the effect again on the same instance, and the second mount must then
  // play the boot again.
  let cut = false;
  // Whether a sequence has started and the board has not finished assembling. The phase cannot say
  // this: the overlay is `off` while the last part of the assembly still runs.
  let running = false;
  // Whether scrolling skips too. Only the first boot takes it: a replay follows a click, and a wheel
  // or trackpad may still send its last events then.
  let scrollSkips = true;
  // A sequence cut while it plays marks the boot as seen a microtask later, and a remount of the
  // same instance cancels that. Strict Mode remounts synchronously, so its cleanup never marks the
  // boot as seen. A real unmount does.
  let seenPending = false;
  const listeners = new Set<() => void>();

  const show = (next: View): void => {
    view = next;
    for (const listener of listeners) listener();
  };
  const clear = (): void => {
    for (const id of timers) window.clearTimeout(id);
    timers = [];
  };
  const after = (ms: number, fn: () => void): void => {
    timers.push(window.setTimeout(fn, ms));
  };

  // After the assembly, on desktop and tablet, the drawer opens on its welcome pane unless it is
  // already open or a run has started.
  const welcome = (): void => {
    if (!matchMedia("(min-width: 768px)").matches) return;
    if (deps.getUi().drawerOpen || deps.getRun().status !== "idle") return;
    deps.setUi({ drawerOpen: true, tab: "answer" });
  };

  const finish = (): void => {
    if (view.phase !== "play") return;
    clear();
    markSeen();
    deps.setUi({ bootSeen: true });
    show({ phase: "fade", shown: deps.lines });
    setBoot("assemble");
    after(tokens.duration["boot-fade"], () => {
      show(OFF);
    });
    after(assemblyMs(ASSEMBLY_ELEMENTS), () => {
      running = false;
      setBoot(null);
      welcome();
    });
  };

  const play = (from: number): void => {
    clear();
    skipsFrom = from;
    const first = from === Number.NEGATIVE_INFINITY;
    scrollSkips = first;
    const late = first ? waited() : 0;
    running = true;
    deps.setUi({ bootSeen: false });
    setBoot("play");
    show({ phase: "play", shown: 0 });
    for (let index = 0; index < deps.lines; index += 1) {
      after(leftOf(lineAt(index), late), () => {
        show({ phase: "play", shown: index + 1 });
      });
    }
    // A late island still holds the last line long enough to see.
    after(Math.max(leftOf(holdEndsAt(deps.lines), late), tokens.duration["boot-hold"]), finish);
  };

  // If the island unmounts before the assembly ends, <html> is left as a finished sequence leaves
  // it, so CSS never hides the board without the island. The drawer does not open after a cut
  // assembly. The held test frame stays.
  const unmount = (): void => {
    clear();
    const { phase } = view;
    if (running) {
      running = false;
      setBoot(null);
      cut = phase === "play";
      if (cut) {
        seenPending = true;
        queueMicrotask(() => {
          if (!seenPending) return;
          seenPending = false;
          markSeen();
        });
      } else markSeen();
    } else if (phase !== "still") return;
    deps.setUi({ bootSeen: true });
    show(OFF);
  };

  const still = (): void => {
    clear();
    skipsFrom = performance.now();
    scrollSkips = false;
    deps.setUi({ bootSeen: false });
    show({ phase: "still", shown: deps.lines });
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    view: () => view,
    // Continues from the attribute the head script set, or from a sequence the last cleanup cut
    // short.
    mount: () => {
      const state = document.documentElement.getAttribute("data-boot");
      const resume = cut;
      cut = false;
      seenPending = false;
      if (state === "hold") show({ phase: "hold", shown: BOOT_FRAME.lines });
      else if (state === "" || state === "play" || resume) play(Number.NEGATIVE_INFINITY);
      else {
        deps.setUi({ bootSeen: true });
        // The page opened without the boot, but on a first visit: the welcome still belongs to it.
        if (document.documentElement.hasAttribute(WELCOME_ATTRIBUTE)) {
          document.documentElement.removeAttribute(WELCOME_ATTRIBUTE);
          markSeen();
          welcome();
        }
      }
      return unmount;
    },
    // Ignored while a sequence shows or a run is in progress. A replay closes the drawer, because
    // the board assembles from nothing. Under reduced motion it leaves the board and the drawer
    // alone.
    replay: () => {
      if (view.phase !== "off") return;
      const status = deps.getRun().status;
      if (status === "running" || status === "awaiting-approval") return;
      deps.stopLive();
      if (reducedMotion()) {
        still();
        return;
      }
      deps.setUi({ drawerOpen: false });
      play(performance.now());
    },
    skip: (event) => {
      if (event.timeStamp < skipsFrom) return;
      if (!scrollSkips && (event.type === "wheel" || event.type === "touchmove")) return;
      if (view.phase === "play") finish();
      else if (view.phase === "still") {
        deps.setUi({ bootSeen: true });
        show(OFF);
      }
    },
  };
}
