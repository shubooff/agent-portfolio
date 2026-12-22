"use client";

import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import type { DrawerTab } from "@/lib/schema";
import {
  useDrawerStatusParts,
  useRunSnapshot,
  useRunTransition,
  useTraceCount,
} from "@/lib/run/store";
import { type DrawerMove, drawerHeight, drawerOnRun, tabForKey } from "@/lib/ui/drawer";
import {
  type DrawerRequest,
  useDrawerRequests,
  useSetUi,
  useUi,
  useUiSnapshot,
} from "@/lib/ui/store";
import { usePlayQuery } from "@/components/replay/RunPlayer";
import { useStage } from "@/lib/replay/stage-store";

// The drawer: the tablist, the status line, the toggle and the four panels. It sets `data-drawer`
// and the measured open height, `--drawer-h`, and drawer.css does the moving.
//
// On a phone the drawer is in the page flow and always open. Handlers that close it check whether
// the toggle is visible instead of reading the viewport.

type TabLabel = { readonly tab: DrawerTab; readonly label: string };

const TEXT_FIELD = "input, textarea, select, [contenteditable='true']";
// A click on one of these behind the drawer does not close it.
const CONTROL = "button, input, textarea, select, a, form, [role='tab']";

// These two change with every event, so they are separate components and the drawer does not
// re-render.
function TraceCount(): ReactNode {
  return <span>{useTraceCount()}</span>;
}

function DrawerStatus({ idle }: { readonly idle: string }): ReactNode {
  const parts = useDrawerStatusParts();
  if (parts === null) return idle;
  return parts.map((part, index) =>
    part.tone === null ? (
      part.text
    ) : (
      // The parts are a fixed sequence for one status, so the index is a stable key.
      // oxlint-disable-next-line react/no-array-index-key
      <span className={part.tone} key={index}>
        {part.text}
      </span>
    ),
  );
}

export function DrawerTabs(props: {
  readonly label: string;
  readonly tabsLabel: string;
  readonly tabs: readonly TabLabel[];
  // The status line before any run.
  readonly status: string;
  readonly toggle: string;
  readonly panels: Readonly<Record<DrawerTab, ReactNode>>;
}): ReactNode {
  const open = useUi((state) => state.drawerOpen);
  const tab = useUi((state) => state.tab);
  const setUi = useSetUi();
  const getUi = useUiSnapshot();
  const getRun = useRunSnapshot();
  const onDrawerRequest = useDrawerRequests();
  const stage = useStage();
  const playQuery = usePlayQuery();

  const sectionRef = useRef<HTMLElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const tabRefs = useRef<Partial<Record<DrawerTab, HTMLButtonElement | null>>>({});
  const paneRefs = useRef<Partial<Record<DrawerTab, HTMLDivElement | null>>>({});
  // The element that had focus when the visitor opened the drawer. Cleared on every close and when
  // a run opens the drawer, so a later close never returns focus to a stale opener.
  const openerRef = useRef<Element | null>(null);
  // The anchor a request still has to focus. It is kept with its tab, because the request's own
  // render still has the previous tab selected.
  const pendingAnchor = useRef<{ readonly tab: DrawerTab; readonly anchor: string } | null>(null);

  // Runs that ended on the Answer tab, and how many of them `showAnswer` has seen.
  const [answers, setAnswers] = useState(0);
  const shownAnswers = useRef(0);
  // Whether the visitor has scrolled, or pressed a key that can, since the run began.
  const scrolledInRun = useRef(false);

  const order = props.tabs.map((entry) => entry.tab);

  // False on a phone, which hides the toggle. Reads the computed style because Safari has
  // `checkVisibility()` only from 17.4.
  const closes = (): boolean => {
    const toggle = toggleRef.current;
    return toggle !== null && getComputedStyle(toggle).display !== "none";
  };

  const openByVisitor = (next: DrawerTab): void => {
    if (!getUi().drawerOpen) openerRef.current = document.activeElement;
    setUi({ drawerOpen: true, tab: next });
    tabRefs.current[next]?.focus();
  };

  const closeByVisitor = (): void => {
    const section = sectionRef.current;
    const focusInside = section !== null && section.contains(document.activeElement);
    const opener = openerRef.current;
    openerRef.current = null;
    setUi({ drawerOpen: false });
    if (!focusInside) return;
    const body = bodyRef.current;
    if (opener instanceof HTMLElement && opener.isConnected && !body?.contains(opener)) {
      opener.focus();
    } else {
      tabRefs.current[getUi().tab]?.focus();
    }
  };

  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>): void => {
    const next = tabForKey(order, getUi().tab, event.key);
    if (next === null) return;
    event.preventDefault();
    pendingAnchor.current = null;
    openByVisitor(next);
  };

  const onToggle = (): void => {
    pendingAnchor.current = null;
    if (getUi().drawerOpen) closeByVisitor();
    else openByVisitor(getUi().tab);
  };

  // A run that opens or closes the drawer forgets the visitor's opener. One that only switches the
  // tab keeps it.
  const moveByRun = (move: DrawerMove): void => {
    if (move.drawerOpen !== getUi().drawerOpen) openerRef.current = null;
    setUi(move);
  };

  // On a phone the drawer is the end of the page and has nothing to open, so the end of a run scrolls
  // to it. A pending draft moves focus to its form instead, an MCP call is replayed from
  // inside its own panel, and a visitor who types the next question, or who has scrolled to the
  // answer during the run, is left alone.
  const showAnswer = (): void => {
    const section = sectionRef.current;
    const active = document.activeElement;
    // No run begun by the page's player: a test state.
    if (section === null || closes() || stage.snapshot().runs === 0) return;
    if (active instanceof HTMLInputElement) {
      if (active.value !== "") return;
      // Puts the on-screen keyboard away.
      tabRefs.current.answer?.focus({ preventScroll: true });
    }
    if (scrolledInRun.current && section.getBoundingClientRect().top < window.innerHeight / 3) {
      return;
    }
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    section.scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" });
  };

  // A new run closes the drawer and the end of the run opens it. The new run also replaces what the
  // panels show, so focus inside them moves to the selected tab first instead of falling to the
  // page.
  useRunTransition((next, previous) => {
    if (next.runId !== previous.runId) scrolledInRun.current = false;
    if (next.runId !== previous.runId && bodyRef.current?.contains(document.activeElement)) {
      tabRefs.current[getUi().tab]?.focus();
    }
    const move = drawerOnRun(next, previous);
    if (move === null) return;
    moveByRun(move);
    if (move.tab === "answer" && next.status !== "awaiting-approval") setAnswers((n) => n + 1);
  });

  // After the render that shows the answer, so the page already has the answer's height.
  useEffect(() => {
    if (answers === shownAnswers.current) return;
    shownAnswers.current = answers;
    showAnswer();
  });

  useEffect(() => {
    const controller = new AbortController();
    for (const type of ["wheel", "touchmove", "keydown"] as const) {
      document.addEventListener(
        type,
        () => {
          scrolledInRun.current = true;
        },
        { signal: controller.signal, passive: true },
      );
    }
    return () => {
      controller.abort();
    };
  }, []);

  // A command opens the drawer as the visitor's own open, so focus moves to the tab and a close
  // returns it to the ask box.
  const openOnRequest = useEffectEvent(({ tab: next, anchor }: DrawerRequest): void => {
    pendingAnchor.current = anchor === null ? null : { tab: next, anchor };
    openByVisitor(next);
  });
  useEffect(() => onDrawerRequest((request) => openOnRequest(request)), [onDrawerRequest]);

  // An open tab is in the address (`?tab=mcp`), so it survives a reload and can be shared.
  const openFromAddress = useEffectEvent((): void => {
    const asked = new URLSearchParams(window.location.search).get("tab");
    const linked = order.find((entry) => entry === asked);
    if (linked !== undefined) setUi({ drawerOpen: true, tab: linked });
  });
  useEffect(() => openFromAddress(), []);
  const settled = useRef(false);
  useEffect(() => {
    // The first pass has not read the address yet.
    if (!settled.current) {
      settled.current = true;
      return;
    }
    const url = new URL(window.location.href);
    if (open) url.searchParams.set("tab", tab);
    else url.searchParams.delete("tab");
    if (url.href !== window.location.href) window.history.replaceState(null, "", url);
  }, [open, tab]);

  // Focuses the requested anchor once its tab is selected and its panel is visible. If the panel
  // has no such anchor, focus stays on the tab.
  useEffect(() => {
    const pending = pendingAnchor.current;
    if (pending === null || pending.tab !== tab) return;
    const pane = paneRefs.current[tab];
    if (pane == null || pane.hidden) return;
    pendingAnchor.current = null;
    const target = pane.querySelector<HTMLElement>(`#${CSS.escape(pending.anchor)}`);
    if (target === null) return;
    if (!target.hasAttribute("tabindex") && target.tabIndex < 0) target.tabIndex = -1;
    target.focus();
    target.scrollIntoView({ block: "nearest" });
  });

  // The chips are server-rendered buttons without handlers, so one delegated click plays the query
  // a chip names.
  const onPanelClick = useEffectEvent((event: MouseEvent): void => {
    if (!(event.target instanceof Element)) return;
    const id = event.target.closest<HTMLElement>("[data-chip-id]")?.dataset.chipId;
    if (id !== undefined) playQuery(id);
  });

  // Esc closes the open drawer, except from a text field or while an approval is pending.
  const onDocumentKey = useEffectEvent((event: globalThis.KeyboardEvent): void => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (!getUi().drawerOpen || !closes()) return;
    if (event.target instanceof Element && event.target.closest(TEXT_FIELD) !== null) return;
    if (getRun().approval?.state === "pending") return;
    closeByVisitor();
  });

  // Whether an event's target is on the board, outside an open drawer that can close.
  const behindDrawer = (target: EventTarget | null): target is Element => {
    const section = sectionRef.current;
    const board = section?.parentElement ?? null;
    if (section === null || board === null || !(target instanceof Element)) return false;
    if (!getUi().drawerOpen || !closes()) return false;
    return board.contains(target) && !section.contains(target);
  };

  const closeBehind = (): void => {
    openerRef.current = null;
    setUi({ drawerOpen: false });
  };

  const onDocumentClick = useEffectEvent((event: MouseEvent): void => {
    if (behindDrawer(event.target) && event.target.closest(CONTROL) === null) closeBehind();
  });

  // Keyboard focus on a control the drawer covers closes it, so focus is never hidden.
  const onDocumentFocus = useEffectEvent((event: FocusEvent): void => {
    const { target } = event;
    if (!behindDrawer(target) || !target.matches(":focus-visible")) return;
    const top = sectionRef.current?.getBoundingClientRect().top ?? Infinity;
    if (target.closest("main") !== target && target.getBoundingClientRect().bottom > top) {
      closeBehind();
    }
  });

  useEffect(() => {
    const body = bodyRef.current;
    body?.addEventListener("click", onPanelClick);
    document.addEventListener("keydown", onDocumentKey);
    document.addEventListener("click", onDocumentClick);
    document.addEventListener("focusin", onDocumentFocus);
    return () => {
      body?.removeEventListener("click", onPanelClick);
      document.removeEventListener("keydown", onDocumentKey);
      document.removeEventListener("click", onDocumentClick);
      document.removeEventListener("focusin", onDocumentFocus);
    };
  }, []);

  // The open height fits the selected panel. It is kept up to date while closed too, so opening
  // only moves the drawer.
  useEffect(() => {
    const section = sectionRef.current;
    const head = headRef.current;
    const body = bodyRef.current;
    const pane = paneRefs.current[tab];
    const board = section?.parentElement ?? null;
    if (section === null || head === null || body === null || pane == null || board === null) {
      return;
    }
    const measure = (): void => {
      const padding = getComputedStyle(body);
      const content =
        pane.getBoundingClientRect().height +
        parseFloat(padding.paddingTop) +
        parseFloat(padding.paddingBottom);
      const style = getComputedStyle(section);
      // The cap is the viewport less the top bar for a fixed drawer, and the board's height
      // otherwise.
      const over =
        style.position === "fixed"
          ? window.innerHeight - parseFloat(style.getPropertyValue("--size-top-h"))
          : board.clientHeight;
      const value = `${drawerHeight(head.offsetHeight, content, over)}px`;
      if (section.style.getPropertyValue("--drawer-h") === value) return;
      // The closed drawer's transform depends on `--drawer-h`, so a new height would slide it as if
      // it were opening. The transition is switched off for that one style change.
      const closed = section.dataset.drawer !== "open";
      if (closed) section.style.transition = "none";
      section.style.setProperty("--drawer-h", value);
      if (closed) {
        section.getBoundingClientRect();
        section.style.removeProperty("transition");
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    observer.observe(head);
    observer.observe(board);
    // A board taller than the window does not resize with it, so the observer alone would miss a
    // new cap.
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [tab]);

  return (
    <section
      className="drawer"
      data-region="drawer"
      data-drawer={open ? "open" : "closed"}
      aria-label={props.label}
      ref={sectionRef}
    >
      <div className="drawer__h" ref={headRef}>
        <div className="dtabs" role="tablist" aria-label={props.tabsLabel}>
          {props.tabs.map((entry) => (
            <button
              className="dtab type-mono-badge"
              type="button"
              role="tab"
              key={entry.tab}
              id={`tab-${entry.tab}`}
              data-tab={entry.tab}
              aria-selected={entry.tab === tab}
              aria-controls={`panel-${entry.tab}`}
              tabIndex={entry.tab === tab ? 0 : -1}
              ref={(element) => {
                tabRefs.current[entry.tab] = element;
              }}
              onClick={() => {
                pendingAnchor.current = null;
                openByVisitor(entry.tab);
              }}
              onKeyDown={onTabKey}
            >
              {entry.label}
              {entry.tab === "trace" ? (
                <>
                  {" "}
                  · <TraceCount />
                </>
              ) : null}
            </button>
          ))}
        </div>
        <span className="dstat type-mono-badge" data-part="drawer-status">
          <DrawerStatus idle={props.status} />
        </span>
        <button
          className="dtog"
          type="button"
          aria-label={props.toggle}
          aria-expanded={open}
          ref={toggleRef}
          onClick={onToggle}
        >
          ▴
        </button>
      </div>
      <div className="drawer__b" ref={bodyRef}>
        {props.tabs.map((entry) => (
          <div
            className="pane"
            key={entry.tab}
            id={`panel-${entry.tab}`}
            role="tabpanel"
            aria-labelledby={`tab-${entry.tab}`}
            hidden={entry.tab !== tab}
            ref={(element) => {
              paneRefs.current[entry.tab] = element;
            }}
          >
            <h2 className="pane__h type-mono-badge">{entry.label}</h2>
            {props.panels[entry.tab]}
          </div>
        ))}
      </div>
    </section>
  );
}
