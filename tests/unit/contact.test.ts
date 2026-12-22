import { describe, expect, it, vi } from "vitest";
import agentConfig from "../sample-site/agent.config";
import {
  type ApprovalDeps,
  approve,
  approvalResponseEvent,
  type ContactForm,
  contactRequest,
  deny,
  firstInvalid,
  formOf,
  invalidFields,
  outcomeEvent,
  pendingApproval,
} from "@/lib/contact/approval";
import { CONTACT_PATH, type ContactOutcome, postContact, sendTo } from "@/lib/contact/endpoint";
import { reduceAll } from "@/lib/run/reducer";
import { createRunStore } from "@/lib/run/run-store";
import { answerPane, draftView, runStateLabel } from "@/lib/run/selectors";
import { emptyAnswer } from "@/lib/run/answer";
import { initialState } from "@/lib/run/state";
import { AgentEventSchema, type ContactRequest } from "@/lib/schema";
import { contactRun, fitRun, fixture } from "./helpers/runs";

// The approval module, the one place the browser answers an approval, and `postContact`, the one
// seam that sends. The assertions read the events the module applies, because everything on screen
// follows from them.

const words = { mock: agentConfig.ui.contact.mock, noReason: agentConfig.ui.contact.noReason };

const VALID: ContactForm = {
  name: "Ada Reviewer",
  email: "ada@example.com",
  message: "We are hiring a principal architect.",
};
const EMPTY: ContactForm = { name: "", email: "", message: "" };

// A run store that has played the contact fixture to its end, a clock the test moves, and a send
// that answers what the test says, when the test says.
function harness(outcome: ContactOutcome, options: { sendMs?: number; holdMs?: number } = {}) {
  const store = createRunStore();
  for (const event of fixture("contact-run").events) store.getState().apply(event);
  let clock = 10_000;
  const sendMs = options.sendMs ?? 200;
  const posted: ContactRequest[] = [];
  const waited: number[] = [];
  const deps: ApprovalDeps = {
    apply: (event) => store.getState().apply(event),
    getRun: () => store.getState().run,
    now: () => clock,
    // The card showed the approval 2.5 s before the visitor decided.
    shownAt: 7_500,
    post: async (request) => {
      posted.push(request);
      clock += sendMs;
      return outcome;
    },
    holdMs: options.holdMs ?? 1250,
    noReason: words.noReason,
    wait: async (ms) => {
      waited.push(ms);
      clock += ms;
    },
  };
  return { store, deps, posted, waited, advance: (ms: number) => (clock += ms) };
}

describe("the draft's form", () => {
  it("starts from the draft, and is valid only when ContactRequestSchema accepts it", () => {
    const draft = fixture("contact-run").events.find((event) => event.type === "approval-request");
    expect(draft?.type === "approval-request" && formOf(draft.draft)).toEqual(EMPTY);
    expect(contactRequest(VALID, "question")).toEqual({ ...VALID, intent: "question" });
    expect(contactRequest({ ...VALID, email: "ada" }, "question")).toBeNull();
    expect(contactRequest({ ...VALID, message: "too short" }, null)).toBeNull();
    expect(contactRequest({ ...VALID, name: "   " }, null)).toBeNull();
  });

  it("names the invalid fields, and focus goes to the first of them in the form's order", () => {
    expect([...invalidFields(EMPTY)].toSorted()).toEqual(["email", "message", "name"]);
    expect(firstInvalid(EMPTY)).toBe("name");
    expect(firstInvalid({ ...VALID, email: "" })).toBe("email");
    expect(firstInvalid({ ...VALID, message: "short" })).toBe("message");
    // A valid draft, as on the live path, sends focus to Approve and send.
    expect(firstInvalid(VALID)).toBeNull();
  });
});

describe("the pending approval", () => {
  it("exists only once the run has ended awaiting it", () => {
    expect(pendingApproval(initialState())).toBeNull();
    expect(pendingApproval(reduceAll(initialState(), fitRun()))).toBeNull();
    const run = contactRun();
    expect(pendingApproval(reduceAll(initialState(), run.slice(0, -1)))).toBeNull();
    const ended = reduceAll(initialState(), run);
    const finish = run.at(-1);
    expect(pendingApproval(ended)).toEqual({
      runId: "run-contact",
      callId: "k1",
      intent: "question",
      seq: finish?.seq,
      baseMs: finish?.atMs,
    });
  });

  it("builds events that continue the run's seq and atMs and parse as the union's", () => {
    const pending = pendingApproval(reduceAll(initialState(), contactRun()));
    if (pending === null) throw new Error("the contact run awaits approval");
    const response = approvalResponseEvent(pending, true, 2500.4);
    expect(AgentEventSchema.parse(response)).toEqual({
      type: "approval-response",
      seq: pending.seq + 1,
      atMs: pending.baseMs + 2500,
      callId: "k1",
      approved: true,
    });
    const sent = outcomeEvent(pending, { sent: true, message: "x".repeat(200) }, 2700, 199.6);
    expect(AgentEventSchema.parse(sent)).toMatchObject({
      type: "tool-result",
      seq: pending.seq + 2,
      atMs: pending.baseMs + 2700,
      durationMs: 200,
      itemCount: 0,
      sourceIds: [],
    });
    expect(sent.type === "tool-result" && sent.summary).toHaveLength(160);
    const failed = outcomeEvent(pending, { sent: false, message: "down" }, 2700, 200);
    expect(AgentEventSchema.parse(failed)).toMatchObject({ type: "tool-error", message: "down" });
  });
});

describe("the Answer tab over the contact run", () => {
  it("composes until run-finish, then shows the prompt and the pending draft card", () => {
    const run = contactRun();
    expect(answerPane(reduceAll(initialState(), run.slice(0, -1)), emptyAnswer())).toEqual({
      kind: "composing",
    });
    const view = answerPane(reduceAll(initialState(), run), emptyAnswer());
    expect(view).toMatchObject({
      kind: "answer",
      prompt: "How do I contact Robin?",
      cards: [],
      draft: { runId: "run-contact", callId: "k1", state: "pending", message: null },
      followUpsOf: null,
    });
    expect(answerPane(reduceAll(initialState(), fitRun()), emptyAnswer())).toMatchObject({
      draft: null,
    });
  });
});

describe("approve", () => {
  it("applies approval-response, posts the form, holds for the ticket, then applies the result", async () => {
    const { store, deps, posted, waited } = harness({ sent: true, message: "Sent. He replies." });
    expect(await approve(deps, VALID)).toBe("sent");
    expect(posted).toEqual([{ ...VALID, intent: "question" }]);
    // The send took 200 ms of the 1250 ms the call ticket flies; the outcome waits out the rest.
    expect(waited).toEqual([1050]);
    const { run } = store.getState();
    const [response, result] = run.events.slice(-2);
    // atMs: run-finish's 4 ms, plus 2.5 s from the card showing the approval to the decision.
    expect(response).toMatchObject({ type: "approval-response", seq: 9, atMs: 2504 });
    // Measured when the answer came, not when it was released: 2.7 s, and a 200 ms send.
    expect(result).toMatchObject({
      type: "tool-result",
      seq: 10,
      atMs: 2704,
      durationMs: 200,
      summary: "Sent. He replies.",
    });
    expect(run.status).toBe("finished");
    expect(run.dropped).toBe(0);
    expect(draftView(run)).toMatchObject({ state: "sent", message: "Sent. He replies." });
  });

  // A card that Start again filled sends the intent it carried from the draft before, not the
  // scripted run's `question`.
  it("posts the intent it is given in place of the draft's", async () => {
    const { deps, posted } = harness({ sent: true, message: "Sent." });
    expect(await approve(deps, VALID, "role")).toBe("sent");
    expect(posted).toEqual([{ ...VALID, intent: "role" }]);
  });

  it("does not hold when the send outlasts the ticket", async () => {
    const { deps, waited } = harness({ sent: true, message: "Sent." }, { sendMs: 2000 });
    await approve(deps, VALID);
    expect(waited).toEqual([]);
  });

  it("applies a tool-error for a failed send; the card says not sent with the message", async () => {
    const { store, deps } = harness({ sent: false, message: words.mock });
    expect(await approve(deps, VALID)).toBe("failed");
    const { run } = store.getState();
    expect(run.events.at(-1)).toMatchObject({ type: "tool-error", message: words.mock });
    expect(run.status).toBe("finished");
    expect(runStateLabel(run).text).toBe("not sent");
    expect(draftView(run)).toMatchObject({ state: "failed", message: words.mock });
  });

  it("does nothing for an invalid form, and nothing for a second press while sending", async () => {
    const { store, deps, posted } = harness({ sent: true, message: "Sent." });
    const before = store.getState().run;
    expect(await approve(deps, { ...VALID, email: "ada" })).toBe("ignored");
    expect(store.getState().run).toBe(before);
    const first = approve(deps, VALID);
    expect(await approve(deps, VALID)).toBe("ignored");
    await first;
    expect(posted).toHaveLength(1);
    expect(store.getState().run.dropped).toBe(0);
  });

  // A send that rejects still ends the run, with a tool-error that says why. approve itself never
  // rejects, so the card's `void approve(...)` leaves no unhandled rejection.
  it("turns a post that rejects into a tool-error with the error's message, after the hold", async () => {
    const { store, deps, waited, advance } = harness({ sent: true, message: "unused" });
    const rejecting: ApprovalDeps = {
      ...deps,
      post: async () => {
        advance(300);
        throw new TypeError("Load failed");
      },
    };
    await expect(approve(rejecting, VALID)).resolves.toBe("failed");
    expect(waited).toEqual([950]);
    const { run } = store.getState();
    expect(run.events.at(-1)).toMatchObject({
      type: "tool-error",
      seq: 10,
      atMs: 2804,
      durationMs: 300,
      message: "Load failed",
    });
    expect(run.status).toBe("finished");
    expect(draftView(run)).toMatchObject({ state: "failed", message: "Load failed" });
  });

  it("names no reason it was not given: a rejection without a message says the config's line", async () => {
    for (const reason of [undefined, "boom", new Error("   ")]) {
      const { store, deps } = harness({ sent: true, message: "unused" });
      const rejecting: ApprovalDeps = {
        ...deps,
        post: () => Promise.reject(reason),
      };
      await expect(approve(rejecting, VALID)).resolves.toBe("failed");
      expect(store.getState().run.events.at(-1)).toMatchObject({
        type: "tool-error",
        message: words.noReason,
      });
    }
  });

  it("a hold that rejects shows the answer at once and changes nothing in it", async () => {
    const failing = async (): Promise<void> => {
      throw new Error("timer gone");
    };
    const sent = harness({ sent: true, message: "Sent. He replies." });
    await expect(approve({ ...sent.deps, wait: failing }, VALID)).resolves.toBe("sent");
    expect(sent.store.getState().run.events.at(-1)).toMatchObject({
      type: "tool-result",
      summary: "Sent. He replies.",
      durationMs: 200,
    });
    const refused = harness({ sent: false, message: "Refused." });
    await expect(approve({ ...refused.deps, wait: failing }, VALID)).resolves.toBe("failed");
    expect(refused.store.getState().run.events.at(-1)).toMatchObject({
      type: "tool-error",
      message: "Refused.",
    });
    expect(draftView(refused.store.getState().run)).toMatchObject({ state: "failed" });
  });

  // A `post` or a `wait` that throws before it returns a promise has the same outcome as one that
  // rejects.
  it("treats a post that throws synchronously like one that rejects", async () => {
    const { store, deps, waited, advance } = harness({ sent: true, message: "unused" });
    const throwing: ApprovalDeps = {
      ...deps,
      post: () => {
        advance(300);
        throw new TypeError("Load failed");
      },
    };
    await expect(approve(throwing, VALID)).resolves.toBe("failed");
    expect(waited).toEqual([950]);
    const { run } = store.getState();
    expect(run.events.at(-1)).toMatchObject({
      type: "tool-error",
      durationMs: 300,
      message: "Load failed",
    });
    expect(draftView(run)).toMatchObject({ state: "failed", message: "Load failed" });
  });

  it("treats a wait that throws synchronously like one that rejects", async () => {
    const { store, deps } = harness({ sent: true, message: "Sent. He replies." });
    const throwing: ApprovalDeps = {
      ...deps,
      wait: () => {
        throw new Error("timer gone");
      },
    };
    await expect(approve(throwing, VALID)).resolves.toBe("sent");
    expect(store.getState().run.events.at(-1)).toMatchObject({
      type: "tool-result",
      summary: "Sent. He replies.",
      durationMs: 200,
    });
  });

  it("leaves a run that replaced the approved one alone", async () => {
    const { store, deps } = harness({ sent: true, message: "Sent." });
    const sending = approve(
      { ...deps, wait: async () => fitRun().forEach((event) => store.getState().apply(event)) },
      VALID,
    );
    await sending;
    const { run } = store.getState();
    expect(run.runId).toBe("fit-1");
    expect(run.dropped).toBe(0);
    expect(run.events.some((event) => event.type === "tool-result" && event.callId === "k1")).toBe(
      false,
    );
  });
});

describe("deny", () => {
  it("applies approval-response false and nothing else; the run is done, not sent", () => {
    const { store, deps, posted } = harness({ sent: true, message: "Sent." });
    expect(deny(deps)).toBe("denied");
    const { run } = store.getState();
    expect(run.events.at(-1)).toMatchObject({
      type: "approval-response",
      approved: false,
      seq: 9,
      atMs: 2504,
    });
    expect(posted).toEqual([]);
    expect(run.status).toBe("finished");
    expect(runStateLabel(run)).toMatchObject({ s: "done", text: "not sent" });
    expect(draftView(run)).toMatchObject({ state: "denied", message: null });
    expect(deny(deps)).toBe("ignored");
  });
});

describe("postContact", () => {
  const request: ContactRequest = { ...VALID, intent: "question" };

  function answering(status: number, body: unknown): typeof fetch {
    return vi.fn(
      async () =>
        new Response(body === undefined ? "not json" : JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
    );
  }

  it("without an endpoint is the mock: no request, and it says nothing was sent", async () => {
    const send = vi.fn<typeof fetch>();
    expect(await postContact(request, { endpoint: null, words, fetch: send })).toEqual({
      sent: false,
      message: words.mock,
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("posts the form as JSON to the path, and a 2xx that says sent is sent", async () => {
    const send = answering(200, { state: "sent", message: "Sent. He will reply." });
    expect(await postContact(request, { endpoint: CONTACT_PATH, words, fetch: send })).toEqual({
      sent: true,
      message: "Sent. He will reply.",
    });
    expect(send).toHaveBeenCalledWith(CONTACT_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
      signal: expect.any(AbortSignal),
    });
  });

  // A post that never answers would leave the card in `sending`. The deadline aborts it, and the
  // card says not sent in the abort's own words.
  it("gives up at its deadline: a post that never answers is not sent", async () => {
    const hangs = vi.fn<typeof fetch>(
      (_, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          signal?.addEventListener("abort", () => reject(signal.reason));
        }),
    );
    const outcome = await postContact(request, {
      endpoint: CONTACT_PATH,
      words,
      fetch: hangs,
      timeoutMs: 20,
    });
    expect(outcome.sent).toBe(false);
    expect(outcome.message.length).toBeGreaterThan(0);
    expect(hangs.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it("has a default deadline longer than the server's own", async () => {
    const { CONTACT_POST_TIMEOUT_MS } = await import("@/lib/contact/endpoint");
    // The server waits up to 5 s for BotID and 10 s for the provider.
    expect(CONTACT_POST_TIMEOUT_MS).toBeGreaterThan(15_000);
  });

  it("is not sent for a 2xx that says mocked or refused, or a non-2xx, in the server's words", async () => {
    for (const [status, state] of [
      [200, "mocked"],
      [200, "refused"],
      [502, "refused"],
    ] as const) {
      const send = answering(status, { state, message: "Nothing was sent." });
      expect(await postContact(request, { endpoint: CONTACT_PATH, words, fetch: send })).toEqual({
        sent: false,
        message: "Nothing was sent.",
      });
    }
  });

  it("the card's send path posts to the path it is given, and null is the mock", async () => {
    const send = answering(200, { state: "sent", message: "Sent." });
    expect(await sendTo(CONTACT_PATH, { words, fetch: send })(request)).toEqual({
      sent: true,
      message: "Sent.",
    });
    expect(send).toHaveBeenCalledWith(CONTACT_PATH, expect.anything());
    const unused = answering(200, { state: "sent", message: "Sent." });
    expect(await sendTo(null, { words, fetch: unused })(request)).toEqual({
      sent: false,
      message: words.mock,
    });
    expect(unused).not.toHaveBeenCalled();
  });

  it("names the status when the answer cannot be read, and the error when the network fails", async () => {
    const unreadable = answering(500, undefined);
    expect(
      await postContact(request, { endpoint: CONTACT_PATH, words, fetch: unreadable }),
    ).toEqual({ sent: false, message: `${words.noReason} (HTTP 500).` });
    const offline = vi.fn<typeof fetch>(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(await postContact(request, { endpoint: CONTACT_PATH, words, fetch: offline })).toEqual({
      sent: false,
      message: "Failed to fetch",
    });
  });
});
