"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { tokens } from "@/lib/motion/tokens";
import { stateRouteActive } from "@/lib/replay/fixture-states";
import { useStage } from "@/lib/replay/stage-store";
import { type Layout, viewportPacing } from "@/lib/replay/pacer";
import type { AnswerState } from "@/lib/run/answer";
import type { RunState } from "@/lib/run/state";
import { useAnswerTransition, useRunTransition, useTicketEvents } from "@/lib/run/store";
import {
  answerTicket,
  type Box,
  firstCard,
  heldProgress,
  type TicketSignal,
  type TicketSpec,
  type TicketWords,
  ticketsFor,
  timeAt,
  type WireKey,
  type WirePath,
  wirePaths,
} from "@/lib/run/wires";
import type { AgentEvent, ContextCardId, RunStatus, ToolName } from "@/lib/schema";

// The wires, the tickets that travel along them and the idle heartbeat. All of it is decoration
// (`aria-hidden`): the timeline and the Trace tab carry the same information as text. A controller
// outside React draws it with the Web Animations API, because rendering a ticket per event would
// re-render the board.

const SVG = "http://www.w3.org/2000/svg";

// A labelled ticket's dot is a separate element in a layer under every label. An element with an
// `offset-path` is a stacking context, so a dot inside a ticket would paint over the labels of
// earlier tickets.
type Flight = {
  readonly spec: TicketSpec;
  readonly element: HTMLDivElement;
  readonly dot: HTMLDivElement | null;
  readonly travel: Animation;
  readonly glide: Animation | null;
  readonly fill: Animation;
  readonly lit: SVGPathElement;
  readonly lane: number | null;
};

type Ghost = { readonly element: HTMLDivElement; readonly segment: SVGPathElement };

type Deps = {
  readonly contextKeys: readonly ContextCardId[];
  readonly tools: readonly ToolName[];
  readonly words: TicketWords;
  // Whether this is a test build, which has the state route.
  readonly stateRoute: boolean;
  readonly heartbeat: boolean;
};

type Controller = {
  readonly mount: (svg: SVGSVGElement, layer: HTMLDivElement) => () => void;
  readonly events: (accepted: readonly AgentEvent[], run: RunState, restarted: boolean) => void;
  readonly answer: (next: AnswerState, previous: AnswerState) => void;
  readonly status: (next: RunStatus) => void;
};

// An animation's `finished` rejects when it is cancelled, which is how a new run ends a flight.
function settled(animation: Animation, then: () => void): void {
  animation.finished.then(then, () => undefined);
}

// `begun` returns how many runs the page's own player has begun, and `skipped` whether the visitor
// skipped the current one.
function createWires(deps: Deps, begun: () => number, skipped: () => boolean): Controller {
  let svg: SVGSVGElement | null = null;
  let layer: HTMLDivElement | null = null;
  let dots: HTMLDivElement | null = null;
  let board: HTMLElement | null = null;
  let base: SVGGElement | null = null;
  let lit: SVGGElement | null = null;
  let layout: Layout = "desktop";
  let reduced = false;
  // The page was opened through the state route, which never runs the heartbeat.
  let route = false;
  // Tickets are held still for the state route's own fixture, never for a run the visitor starts
  // afterwards.
  let held = false;
  let status: RunStatus = "idle";
  let beat: number | null = null;
  // One beat per idle period: motion that repeats for longer than five seconds needs a control.
  let beaten = false;
  let order: readonly WirePath[] = [];
  const paths = new Map<WireKey, SVGPathElement>();
  const lits = new Map<WireKey, SVGPathElement>();
  const flights = new Set<Flight>();
  const ghosts = new Set<Ghost>();
  const lanes = new Set<number>();

  const moving = (): boolean => !reduced && layout !== "phone";

  function boxOf(element: Element | null, origin: DOMRect): Box | null {
    if (element === null) return null;
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return null;
    return {
      left: rect.left - origin.left,
      top: rect.top - origin.top,
      right: rect.right - origin.left,
      bottom: rect.bottom - origin.top,
    };
  }

  function card(selector: string): Element | null {
    return board?.querySelector(selector) ?? null;
  }

  function present<T>(value: T | null): value is T {
    return value !== null;
  }

  // The rendered boxes, relative to the board. CSS lays out the cards.
  function measure(): void {
    if (board === null || base === null) return;
    const origin = board.getBoundingClientRect();
    const bar = Number.parseFloat(getComputedStyle(board).getPropertyValue("--size-bar-h"));
    const next = wirePaths(
      {
        boardHeight: board.clientHeight,
        barHeight: Number.isFinite(bar) ? bar : 0,
        context: deps.contextKeys
          .map((key) => {
            const box = boxOf(card(`[data-region="context"] [data-context="${key}"]`), origin);
            return box === null ? null : { key, box };
          })
          .filter(present),
        gate: boxOf(card('[data-region="gate"]'), origin),
        agent: boxOf(card('[data-region="agent"]'), origin),
        timeline: boxOf(card('[data-region="timeline"]'), origin),
        tools: deps.tools
          .map((tool) => {
            const box = boxOf(card(`[data-region="tools"] [data-tool="${tool}"]`), origin);
            return box === null ? null : { tool, box };
          })
          .filter(present),
      },
      layout,
    );
    const keep = new Set(next.map((path) => path.key));
    for (const [key, element] of paths) {
      if (keep.has(key)) continue;
      element.remove();
      paths.delete(key);
      lits.get(key)?.remove();
      lits.delete(key);
    }
    for (const flight of flights) {
      if (!keep.has(flight.spec.wire)) land(flight, false);
    }
    for (const { key, d } of next) {
      let element = paths.get(key);
      if (element === undefined) {
        element = document.createElementNS(SVG, "path");
        element.setAttribute("class", "wire");
        element.setAttribute("pathLength", "1");
        element.dataset.wire = key;
        base.append(element);
        paths.set(key, element);
      }
      if (element.getAttribute("d") !== d) {
        element.setAttribute("d", d);
        lits.get(key)?.setAttribute("d", d);
        for (const flight of flights) {
          if (flight.spec.wire !== key) continue;
          flight.element.style.setProperty("offset-path", `path("${d}")`);
          flight.dot?.style.setProperty("offset-path", `path("${d}")`);
        }
      }
    }
    order = next;
  }

  // The wires draw in one after another once the board has assembled. Under reduced motion they are
  // simply there.
  function drawIn(): void {
    if (!moving()) return;
    order.forEach(({ key }, index) => {
      const element = paths.get(key);
      if (element === undefined) return;
      element.style.setProperty("stroke-dasharray", "1");
      const stagger = index * tokens.duration["wire-stagger"];
      const animation = element.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], {
        duration: tokens.duration["wire-draw"],
        delay: stagger,
        easing: tokens.easing.standard,
        fill: "backwards",
      });
      settled(animation, () => element.style.removeProperty("stroke-dasharray"));
    });
  }

  function litFor(wire: WireKey, signal: TicketSignal): SVGPathElement | null {
    const path = paths.get(wire);
    if (path === undefined || lit === null) return null;
    let element = lits.get(wire);
    if (element === undefined) {
      element = document.createElementNS(SVG, "path");
      element.setAttribute("class", "wire wire--lit");
      element.setAttribute("pathLength", "1");
      element.dataset.lit = wire;
      lit.append(element);
      lits.set(wire, element);
    }
    element.setAttribute("d", path.getAttribute("d") ?? "");
    element.dataset.k = signal;
    return element;
  }

  // The faint trail a wire keeps after its ticket.
  function trail(element: SVGPathElement, fade: boolean): void {
    for (const animation of element.getAnimations()) animation.cancel();
    element.style.opacity = String(tokens.value.trail);
    if (!fade) return;
    element.animate([{ opacity: 1 }, { opacity: tokens.value.trail }], {
      duration: tokens.duration["trail-fade"],
      easing: tokens.easing.standard,
    });
  }

  function freeLane(): number {
    let lane = 0;
    while (lanes.has(lane)) lane += 1;
    lanes.add(lane);
    return lane;
  }

  function dotOf(): HTMLSpanElement {
    const dot = document.createElement("span");
    dot.className = "ticket__dot";
    return dot;
  }

  function dotElement(spec: TicketSpec, d: string): HTMLDivElement {
    const element = document.createElement("div");
    element.className = "ticket";
    element.dataset.dot = spec.kind;
    element.dataset.k = spec.signal;
    element.style.setProperty("offset-path", `path("${d}")`);
    element.append(dotOf());
    return element;
  }

  function ticketElement(
    spec: Pick<TicketSpec, "kind" | "wire" | "signal" | "small" | "back" | "label">,
    d: string,
    lane: number | null,
  ): HTMLDivElement {
    const element = document.createElement("div");
    element.className = "ticket";
    element.dataset.part = "ticket";
    element.dataset.ticket = spec.kind;
    element.dataset.wire = spec.wire;
    element.dataset.k = spec.signal;
    if (spec.small) element.dataset.small = "";
    element.style.setProperty("offset-path", `path("${d}")`);
    if (spec.label === null || lane === null) {
      element.append(dotOf());
      return element;
    }
    const label = document.createElement("div");
    label.className = "ticket__label";
    label.style.setProperty("--lane", String(lane));
    if (spec.back) label.dataset.back = "";
    const first = document.createElement("div");
    first.className = "ticket__1";
    if (spec.label.tag !== null) {
      const tag = document.createElement("em");
      tag.textContent = spec.label.tag;
      first.append(tag);
    }
    first.append(spec.label.title);
    label.append(first);
    if (spec.label.sub !== null) {
      const second = document.createElement("div");
      second.className = "ticket__2";
      second.textContent = spec.label.sub;
      label.append(second);
    }
    element.append(label);
    return element;
  }

  // Ends a flight: the ticket goes and its wire keeps a trail, faded in unless `fade` is false.
  function land(flight: Flight, fade: boolean): void {
    if (!flights.delete(flight)) return;
    flight.element.remove();
    flight.dot?.remove();
    if (flight.lane !== null) lanes.delete(flight.lane);
    flight.fill.cancel();
    const busy = [...flights].some((other) => other.lit === flight.lit);
    if (!busy && flight.lit.isConnected) trail(flight.lit, fade);
  }

  // An interrupted ticket fades out from where it is instead of snapping. Its position and its
  // wire's fill are frozen first. Under reduced motion or on a phone it is removed at once.
  function freeze(animation: Animation): void {
    animation.pause();
    try {
      animation.commitStyles();
    } catch {
      // `commitStyles` throws when the element is not rendered, as on a phone. There is no style to
      // keep.
    }
    animation.cancel();
  }

  function fadeOut(element: Element, animations: readonly Animation[], then: () => void): void {
    for (const animation of animations) freeze(animation);
    if (!moving()) {
      then();
      return;
    }
    const fade = element.animate([{ opacity: 0 }], {
      duration: tokens.duration.fast,
      easing: tokens.easing.exit,
      fill: "forwards",
    });
    settled(fade, then);
  }

  function interrupt(flight: Flight): void {
    flights.delete(flight);
    if (flight.lane !== null) lanes.delete(flight.lane);
    fadeOut(flight.element, [flight.travel], () => flight.element.remove());
    const { dot, glide } = flight;
    if (dot !== null && glide !== null) fadeOut(dot, [glide], () => dot.remove());
    freeze(flight.fill);
  }

  function start(spec: TicketSpec): void {
    if (!moving() || skipped() || layer === null || dots === null) return;
    const d = paths.get(spec.wire)?.getAttribute("d");
    const lit = litFor(spec.wire, spec.signal);
    if (d === undefined || d === null || lit === null) return;

    // On the state route a finished call shows its trail and an open one is held part-way, so the
    // frame is the same every time.
    const heldCalls = [...flights].filter((flight) => flight.spec.kind === "call").length;
    if (held) {
      if (spec.kind === "result") {
        for (const flight of flights) if (flight.spec.callId === spec.callId) land(flight, false);
      }
      if (spec.kind !== "call") {
        trail(lit, false);
        return;
      }
    }

    const lane = spec.label === null ? null : freeLane();
    const element = ticketElement(spec, d, lane);
    const dot = lane === null ? null : dotElement(spec, d);
    if (dot === null) dots.append(element);
    else {
      dots.append(dot);
      layer.append(element);
    }
    const duration = tokens.duration[spec.duration];
    const timing = { duration, delay: spec.delay, easing: tokens.easing.packet };
    const [from, to] = spec.back ? ["100%", "0%"] : ["0%", "100%"];
    const keyframes = [
      { offsetDistance: from, opacity: 1 },
      { offsetDistance: to, opacity: 1 },
    ];
    const travel = element.animate(keyframes, timing);
    const glide = dot === null ? null : dot.animate(keyframes, timing);
    for (const animation of lit.getAnimations()) animation.cancel();
    lit.style.opacity = "1";
    const fill = lit.animate([{ strokeDashoffset: spec.back ? -1 : 1 }, { strokeDashoffset: 0 }], {
      ...timing,
      fill: "backwards",
    });
    const flight: Flight = { spec, element, dot, travel, glide, fill, lit, lane };
    flights.add(flight);
    if (held) {
      const at = spec.delay + duration * timeAt(tokens.easing.packet, heldProgress(heldCalls));
      for (const animation of [travel, glide, fill]) {
        if (animation === null) continue;
        animation.pause();
        animation.currentTime = at;
      }
      return;
    }
    settled(travel, () => land(flight, true));
  }

  // Fades out every ticket, lit wire and trail.
  function clear(): void {
    for (const flight of flights) interrupt(flight);
    for (const element of lits.values()) {
      fadeOut(element, element.getAnimations(), () => element.remove());
    }
    lits.clear();
    lanes.clear();
    for (const ghost of ghosts) {
      ghosts.delete(ghost);
      fadeOut(ghost.element, ghost.element.getAnimations(), () => ghost.element.remove());
      ghost.segment.remove();
    }
  }

  // The heartbeat: one unlabelled dot along a random context wire.
  function pulse(): void {
    if (dots === null || lit === null) return;
    const wires = order.filter(({ key }) => key.startsWith("ctx-"));
    const wire = wires[Math.floor(Math.random() * wires.length)];
    if (wire === undefined) return;
    const element = ticketElement(
      { kind: "context", wire: wire.key, signal: "context", small: true, back: false, label: null },
      wire.d,
      null,
    );
    element.dataset.ticket = "heartbeat";
    const segment = document.createElementNS(SVG, "path");
    segment.setAttribute("class", "wire wire--ghost");
    segment.setAttribute("pathLength", "1");
    segment.setAttribute("d", wire.d);
    segment.dataset.k = "context";
    dots.append(element);
    lit.append(segment);
    const timing = { duration: tokens.duration.heartbeat, easing: tokens.easing.packet };
    const opacity = tokens.value.heartbeat;
    const travel = element.animate(
      [
        { offsetDistance: "0%", opacity },
        { offsetDistance: "100%", opacity },
      ],
      timing,
    );
    segment.animate([{ strokeDashoffset: 0.18 }, { strokeDashoffset: -0.82 }], timing);
    const ghost: Ghost = { element, segment };
    ghosts.add(ghost);
    settled(travel, () => {
      ghosts.delete(ghost);
      element.remove();
      segment.remove();
    });
  }

  // The heartbeat runs while the board is idle and visible, on a desktop, after the boot, and never
  // under reduced motion or on the state route. Otherwise no timer runs.
  function sync(): void {
    const on =
      deps.heartbeat &&
      !beaten &&
      board !== null &&
      layout === "desktop" &&
      !reduced &&
      !route &&
      status === "idle" &&
      !document.hidden &&
      !document.documentElement.hasAttribute("data-boot");
    if (on && beat === null) {
      beat = window.setTimeout(() => {
        beat = null;
        beaten = true;
        pulse();
      }, tokens.duration["heartbeat-interval"]);
    }
    if (!on && beat !== null) {
      window.clearTimeout(beat);
      beat = null;
    }
  }

  function readMedia(): void {
    const pacing = viewportPacing();
    layout = pacing.layout;
    reduced = pacing.reducedMotion;
    if (!moving()) clear();
  }

  return {
    mount: (svgElement, layerElement) => {
      svg = svgElement;
      layer = layerElement;
      board = svgElement.parentElement;
      route = stateRouteActive(deps.stateRoute);
      held = route && begun() === 0;
      base = document.createElementNS(SVG, "g");
      lit = document.createElementNS(SVG, "g");
      svg.append(base, lit);
      dots = document.createElement("div");
      layerElement.append(dots);
      readMedia();
      measure();
      sync();

      const observer = new ResizeObserver(() => measure());
      if (board !== null) {
        observer.observe(board);
        const watched = board.querySelectorAll(
          '[data-region="context"], [data-region="tools"], .mid > *, [data-context], [data-region="tools"] [data-tool]',
        );
        for (const element of watched) observer.observe(element);
      }
      let live = true;
      void document.fonts.ready.then(() => {
        if (live) measure();
      });
      const queries = [
        "(max-width: 767px)",
        "(max-width: 1023px)",
        "(prefers-reduced-motion: reduce)",
      ].map((query) => window.matchMedia(query));
      const onMedia = (): void => {
        readMedia();
        measure();
        sync();
      };
      for (const query of queries) query.addEventListener("change", onMedia);
      // `data-boot` goes from "" to "play" to "assemble" and is then removed. The wires draw in
      // when it is removed after the assembly, and are measured again at every step.
      const boot = new MutationObserver((records) => {
        const assembled = records.some(
          (record) =>
            record.oldValue === "assemble" && !document.documentElement.hasAttribute("data-boot"),
        );
        measure();
        if (assembled) drawIn();
        sync();
      });
      boot.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-boot"],
        attributeOldValue: true,
      });
      document.addEventListener("visibilitychange", sync);

      return () => {
        live = false;
        observer.disconnect();
        boot.disconnect();
        for (const query of queries) query.removeEventListener("change", onMedia);
        document.removeEventListener("visibilitychange", sync);
        if (beat !== null) window.clearTimeout(beat);
        beat = null;
        for (const flight of flights) flight.travel.cancel();
        flights.clear();
        ghosts.clear();
        lanes.clear();
        paths.clear();
        lits.clear();
        base?.remove();
        lit?.remove();
        layerElement.replaceChildren();
        svg = null;
        layer = null;
        dots = null;
        board = null;
        base = null;
        lit = null;
      };
    },
    events: (accepted, run, restarted) => {
      if (restarted) {
        clear();
        held = route && begun() === 0;
      }
      for (const event of accepted) {
        // No signal colour outlives a failed run.
        if (event.type === "run-error") clear();
        for (const spec of ticketsFor(event, run, deps.words, deps.contextKeys)) start(spec);
      }
    },
    // The answer ticket flies to the closed drawer, which opens only when the run ends.
    answer: (next, previous) => {
      if (next.runId === null || !firstCard(next, previous)) return;
      start(answerTicket(deps.words));
    },
    status: (next) => {
      status = next;
      beaten = false;
      sync();
    },
  };
}

export function Wires(props: Deps): ReactNode {
  const stage = useStage();
  const [controller] = useState(() => {
    const runs = (): number => stage.snapshot().runs;
    return createWires(props, runs, () => runs() > 0 && !stage.snapshot().typing);
  });
  const svgRef = useRef<SVGSVGElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const svg = svgRef.current;
    const layer = layerRef.current;
    if (svg === null || layer === null) return;
    return controller.mount(svg, layer);
  }, [controller]);

  useTicketEvents(controller.events);
  useAnswerTransition(controller.answer);
  useRunTransition((next: RunState, previous: RunState) => {
    if (next.status !== previous.status) controller.status(next.status);
  });

  return (
    <>
      <svg ref={svgRef} className="wires" aria-hidden="true" />
      <div ref={layerRef} className="tickets" aria-hidden="true" />
    </>
  );
}
