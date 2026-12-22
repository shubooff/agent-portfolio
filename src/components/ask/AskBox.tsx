"use client";

import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Command } from "@/lib/schema";
import { usePlayLive, usePlayQuery } from "@/components/replay/RunPlayer";
import { useRunSnapshot, useRunTransition } from "@/lib/run/store";
import {
  type AskNotice,
  type AskWords,
  commandChips,
  focusesAsk,
  isCommandText,
  knownQuestion,
  type KnownQuestion,
  liveModeOn,
  readSubmission,
  runInProgress,
  settledNotice,
  withSlash,
} from "@/lib/ui/ask";
import { useAnnounce, useRequestBoot, useRequestDrawer, useSetUi, useUi } from "@/lib/ui/store";

// The ask box: the form, the hint and the chip row. The input stays uncontrolled, so text typed
// before hydration is kept and read on mount. The form keeps `method="dialog"`, so without
// JavaScript submitting it does nothing.

type SuggestionChip = { readonly id: string; readonly label: string };

// The breakpoint of the phone layout, as in the stylesheets.
const WIDE = "(min-width: 768px)";

function onWidth(listener: () => void): () => void {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", listener);
  return () => {
    query.removeEventListener("change", listener);
  };
}

// The server renders the short placeholder, which is also right without JavaScript: the commands
// the long one names need it.
function useWide(): boolean {
  return useSyncExternalStore(
    onWidth,
    () => window.matchMedia(WIDE).matches,
    () => false,
  );
}

const TEXT_FIELD = "input, textarea, select, [contenteditable='true']";

export function AskBox(props: {
  readonly maxLength: number;
  readonly placeholder: string;
  readonly placeholderWide: string;
  readonly label: string;
  readonly submit: string;
  // Announced and shown while a posted question waits for the server.
  readonly asking: string;
  readonly words: AskWords;
  // `testSwitch` lets `?live=on` and `?live=off` override `livePrompts`. It is true only in a build
  // made with `NEXT_PUBLIC_E2E=1`.
  readonly livePrompts: boolean;
  readonly testSwitch: boolean;
  readonly chips: readonly SuggestionChip[];
  // Every question that has a run to play, typed or clicked.
  readonly questions: readonly KnownQuestion[];
  readonly commands: readonly Command[];
  // The noscript note, drawn between the form and the chips.
  readonly note: ReactNode;
}): ReactNode {
  const wide = useWide();
  const askText = useUi((state) => state.askText);
  const setUi = useSetUi();
  const requestBoot = useRequestBoot();
  const requestDrawer = useRequestDrawer();
  const announce = useAnnounce();
  const playQuery = usePlayQuery();
  const playLive = usePlayLive();
  const getRun = useRunSnapshot();
  const inputRef = useRef<HTMLInputElement>(null);
  // `/help` with an empty box shows every command chip until the box changes.
  const [helpOpen, setHelpOpen] = useState(false);
  // The notice under the box. A ref mirrors it, so a live question that resolves later reads the
  // notice shown at that moment.
  const [notice, setNotice] = useState<AskNotice | null>(null);
  const shown = useRef<AskNotice | null>(null);
  const hintId = useId();
  // True from the moment a live question is posted until the server accepts or refuses it.
  const [asking, setAsking] = useState(false);

  // Each notice is announced once, when it appears. Repeating the same sentence announces nothing.
  const show = (next: AskNotice | null): void => {
    if (next !== null && shown.current?.text !== next.text) announce(next.text);
    shown.current = next;
    setNotice(next);
  };

  const sync = (value: string): void => {
    setHelpOpen(false);
    show(null);
    setUi({ askText: value, askUnknown: false });
  };

  // A newer run removes the notice that belonged to the run before it.
  useRunTransition((next, previous) => {
    if (next.runId !== previous.runId && shown.current?.lasts === "run") show(null);
  });

  // Text typed before hydration counts as typed.
  useEffect(() => {
    const value = inputRef.current?.value ?? "";
    if (value.length > 0) setUi({ askText: value, askUnknown: false });
  }, [setUi]);

  const clear = (): void => {
    const input = inputRef.current;
    if (input !== null) input.value = "";
    sync("");
  };

  // The box keeps its text until the server accepts the run, so a refused question can be sent
  // again. A refusal is shown only while the box still holds the question it answers.
  const ask = (prompt: string): void => {
    setAsking(true);
    announce(props.asking);
    void playLive(prompt, {
      onAccept: () => {
        setAsking(false);
        if ((inputRef.current?.value ?? "").trim() === prompt) clear();
      },
    }).then((result) => {
      // A question refused as busy leaves the first one's wait alone.
      if (result.kind !== "busy") setAsking(false);
      const next = settledNotice(result, props.words, prompt, inputRef.current?.value ?? "");
      if (next !== null) show(next);
      else if (shown.current?.lasts === "question") show(null);
    });
  };

  // Focus goes to the box, because clearing it can remove the command chip that had focus.
  const run = (command: Command): void => {
    clear();
    inputRef.current?.focus();
    const { action } = command;
    switch (action.kind) {
      case "replay":
        playQuery(action.queryId);
        return;
      case "tab":
        requestDrawer(action.tab, action.anchor);
        return;
      case "boot":
        // Ignored while a run plays or waits for approval. The box still clears.
        if (!runInProgress(getRun().status)) requestBoot();
        return;
      case "help":
        setHelpOpen(true);
        return;
    }
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const submission = readSubmission(inputRef.current?.value ?? "", props.commands);
    switch (submission.kind) {
      case "empty":
        return;
      case "question": {
        const known = knownQuestion(submission.prompt, props.questions);
        if (known !== null) {
          clear();
          playQuery(known);
          return;
        }
        if (liveModeOn(props.livePrompts, props.testSwitch, window.location.search)) {
          ask(submission.prompt);
          return;
        }
        show({ text: props.words.liveOff, lasts: "box" });
        return;
      }
      case "command":
        if (submission.match.kind === "run") run(submission.match.command);
        else setUi({ askUnknown: true });
        return;
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    // The drawer also closes on Esc, but ignores one that comes from a text field.
    if (event.key === "Escape") inputRef.current?.blur();
  };

  // `/` outside a text field focuses the box with the slash in it, unless another handler has
  // claimed the key. The boot overlay does not claim keys, so a `/` that skips the boot also
  // focuses the box.
  const onSlash = useEffectEvent((event: globalThis.KeyboardEvent): void => {
    const input = inputRef.current;
    if (input === null) return;
    const inTextField =
      event.target instanceof Element && event.target.closest(TEXT_FIELD) !== null;
    if (!focusesAsk(event, inTextField)) return;
    event.preventDefault();
    const value = withSlash(input.value);
    input.value = value;
    input.focus();
    input.setSelectionRange(value.length, value.length);
    sync(value);
  });

  useEffect(() => {
    document.addEventListener("keydown", onSlash);
    return () => {
      document.removeEventListener("keydown", onSlash);
    };
  }, []);

  const commandMode = isCommandText(askText) || (helpOpen && askText.length === 0);
  const shownCommands = commandMode ? commandChips(askText, props.commands) : [];

  return (
    <>
      <form method="dialog" onSubmit={onSubmit} aria-busy={asking}>
        <input
          className="type-input"
          name="question"
          maxLength={props.maxLength}
          placeholder={wide ? props.placeholderWide : props.placeholder}
          aria-label={props.label}
          aria-describedby={notice === null ? undefined : hintId}
          autoComplete="off"
          ref={inputRef}
          onInput={(event) => {
            sync(event.currentTarget.value);
          }}
          onKeyDown={onKeyDown}
        />
        <button type="submit" className="type-mono-badge" data-asking={asking ? "" : undefined}>
          {asking ? props.asking : props.submit}
        </button>
      </form>
      {props.note}
      {notice === null ? null : (
        <p className="ask__hint type-caption" id={hintId}>
          {notice.text}
        </p>
      )}
      <div className="chips">
        {commandMode
          ? shownCommands.map((command) => (
              <button
                className="chip chip--cmd type-chip"
                type="button"
                key={command.name}
                data-command={`/${command.name}`}
                onClick={() => {
                  run(command);
                }}
              >
                /{command.name}
                <em>{command.description}</em>
              </button>
            ))
          : props.chips.map((chip) => (
              <button
                className="chip type-chip"
                type="button"
                key={chip.id}
                data-chip-id={chip.id}
                onClick={() => {
                  playQuery(chip.id);
                }}
              >
                {chip.label}
              </button>
            ))}
      </div>
    </>
  );
}
