import { type ReactNode, useEffect, useRef, useState } from "react";
import { usePlayContact } from "@/components/replay/RunPlayer";
import {
  approve,
  type ApprovalDeps,
  type ContactForm,
  contactRequest,
  deny,
  firstInvalid,
  FORM_FIELDS,
  formOf,
  type FormField,
  invalidFields,
} from "@/lib/contact/approval";
import { type ContactTarget, sendTo } from "@/lib/contact/endpoint";
import { costTable, viewportPacing } from "@/lib/replay/pacer";
import type { DraftView } from "@/lib/run/selectors";
import { useApply, useRunSnapshot } from "@/lib/run/store";
import { useSetUi, useUiSnapshot } from "@/lib/ui/store";
import { type ContactWords, DraftCardView } from "./draft-views";

// The contact form a run drafts for the visitor to approve. When the approval is raised, focus goes
// to the first empty or invalid field, or to the approve button. After a decision it goes to the
// outcome line or to `Start again`, so a button that becomes disabled never drops focus to the
// page.

export function DraftCard(props: {
  readonly view: DraftView;
  readonly words: ContactWords;
  // A path to post to, or null for a mock that sends nothing.
  readonly target: ContactTarget;
  // The public address from the content, shown beside the form.
  readonly email: string | null;
}): ReactNode {
  const { view, words } = props;
  const apply = useApply();
  const getRun = useRunSnapshot();
  const playContact = usePlayContact();
  const setUi = useSetUi();
  const getUi = useUiSnapshot();
  // What `Start again` carried into this card's run: the form, and the intent of the draft it came
  // from, which this card sends.
  const [carried] = useState(() => getUi().contactCarry);
  const [form, setForm] = useState<ContactForm>(() => formOf(carried ?? view.draft));
  const intent = carried?.intent ?? view.draft.intent;
  const [edited, setEdited] = useState<ReadonlySet<FormField>>(() => new Set());
  const cardRef = useRef<HTMLElement>(null);
  const fields = useRef<Partial<Record<FormField, HTMLElement>>>({});
  const approveRef = useRef<HTMLButtonElement>(null);
  const noteRef = useRef<HTMLParagraphElement>(null);
  const againRef = useRef<HTMLButtonElement>(null);
  // When this card first showed its pending approval. The events after run-finish are timed from
  // here.
  const shownAt = useRef<number | null>(null);
  const focused = useRef<DraftView["state"] | null>(null);

  // The carry is used once, by the first draft card that mounts after `Start again`.
  useEffect(() => {
    if (getUi().contactCarry !== null) setUi({ contactCarry: null });
  }, [getUi, setUi]);

  useEffect(() => {
    if (view.state === "pending" && shownAt.current === null) shownAt.current = performance.now();
    if (focused.current === view.state) return;
    const previous = focused.current;
    focused.current = view.state;
    const card = cardRef.current;
    const active = document.activeElement;
    // A decision moves focus only from inside the card, or from the page where a disabled button
    // dropped it.
    const owns = card !== null && (card.contains(active) || active === document.body);
    switch (view.state) {
      case "pending": {
        if (previous !== null) return;
        const field = firstInvalid(form);
        (field === null ? approveRef.current : fields.current[field])?.focus();
        return;
      }
      case "sending":
      case "sent":
        if (owns) noteRef.current?.focus();
        return;
      case "failed":
      case "denied":
        if (owns) againRef.current?.focus();
        return;
    }
  });

  // Leaving the page with an unsent, edited draft asks first.
  const unsent = edited.size > 0 && (view.state === "pending" || view.state === "sending");
  useEffect(() => {
    if (!unsent) return;
    const ask = (event: BeforeUnloadEvent): void => event.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => {
      window.removeEventListener("beforeunload", ask);
    };
  }, [unsent]);

  const invalid = invalidFields(form);
  const errors = new Set([...edited].filter((field) => invalid.has(field)));

  const deps = (): ApprovalDeps => ({
    apply,
    getRun,
    now: () => performance.now(),
    shownAt: shownAt.current ?? performance.now(),
    post: sendTo(props.target, { words }),
    holdMs: costTable(viewportPacing())["approval-response"].first,
    wait: (ms) =>
      new Promise((resolve) => {
        window.setTimeout(resolve, ms);
      }),
    noReason: words.noReason,
  });

  return (
    <DraftCardView
      view={view}
      words={words}
      form={form}
      errors={errors}
      email={props.email}
      idPrefix={`draft-${view.callId}`}
      handlers={{
        onField: (field, value) => {
          setForm((current) => ({ ...current, [field]: value }));
          setEdited((current) => new Set(current).add(field));
        },
        onApprove: () => {
          if (contactRequest(form, intent) === null) {
            // Show every error at once and take the visitor to the first.
            setEdited(new Set(FORM_FIELDS));
            const field = firstInvalid(form);
            if (field !== null) fields.current[field]?.focus();
            return;
          }
          void approve(deps(), form, intent);
        },
        onDeny: () => {
          deny(deps());
        },
        onAgain: () => {
          // Plays the contact query again, whether a replay or a live run raised this draft. The
          // carry keeps this card's intent, because the scripted run has its own.
          playContact({ carry: { ...form, intent } });
        },
      }}
      refs={{
        card: cardRef,
        field: (field) => (element) => {
          if (element === null) delete fields.current[field];
          else fields.current[field] = element;
        },
        approve: approveRef,
        note: noteRef,
        again: againRef,
      }}
    />
  );
}
