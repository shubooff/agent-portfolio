import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ContactRequest, ContactRequestSchema, ContactResponseSchema } from "@/lib/schema";

// The claims only the sender can make. Each case stubs `process.env` and imports the sender afresh.
// `resend` is mocked and `fetch` is stubbed to fail, so no request leaves this suite.

const REQUEST: ContactRequest = {
  name: "Dana Reed",
  email: "dana@example.com",
  message: "We are hiring a solutions architect and the harness work is why I am writing.",
  intent: "role",
};

type SendCall = {
  readonly payload: Record<string, unknown>;
  readonly options: { readonly signal?: AbortSignal } | undefined;
};

const provider = vi.hoisted(() => ({
  built: [] as { key: unknown; options: unknown }[],
  calls: [] as SendCall[],
  error: null as { name: string; message: string; statusCode: number | null } | null,
  throws: false,
  empty: false,
}));

vi.mock("resend", () => ({
  Resend: class {
    constructor(key: unknown, options: unknown) {
      provider.built.push({ key, options });
    }
    readonly emails = {
      send: (payload: Record<string, unknown>, options?: { signal?: AbortSignal }) => {
        provider.calls.push({ payload, options });
        if (provider.throws) throw new Error("socket hang up for owner@example.test");
        if (provider.empty) return Promise.resolve({ data: null, error: null, headers: null });
        return Promise.resolve(
          provider.error === null
            ? { data: { id: "email-1" }, error: null, headers: null }
            : { data: null, error: provider.error, headers: null },
        );
      },
    };
  },
}));

const logged: string[] = [];

async function load(env: Record<string, string | undefined> = {}) {
  vi.resetModules();
  vi.stubEnv("CONTACT_TO", "owner@example.test");
  vi.stubEnv("RESEND_API_KEY", "re_dummy_not_a_key");
  vi.stubEnv("CONTACT_SEND", "on");
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const loaded = await import("@/lib/agent/dispatch");
  return (input: unknown) => loaded.dispatchContact(input, { requestId: "req-1" });
}

beforeEach(() => {
  provider.built = [];
  provider.calls = [];
  provider.error = null;
  provider.throws = false;
  provider.empty = false;
  logged.length = 0;
  vi.stubGlobal("fetch", () => Promise.reject(new Error("no network in this suite")));
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Nothing the visitor wrote, and not the recipient, is in any log line. */
function expectQuietLogs(): void {
  for (const line of logged) {
    for (const secret of [REQUEST.name, REQUEST.email, REQUEST.message, "owner@example.test"]) {
      expect(line).not.toContain(secret);
    }
  }
}

describe("ContactRequestSchema · the recipient and the caps", () => {
  it("rejects a body that names a recipient, in any spelling", () => {
    for (const field of ["to", "recipient", "cc", "bcc", "replyTo", "from"]) {
      expect(ContactRequestSchema.safeParse({ ...REQUEST, [field]: "a@b.test" }).success).toBe(
        false,
      );
    }
  });

  it("rejects each field past its cap and a message too short to be one", () => {
    for (const bad of [
      { name: "x".repeat(81) },
      { name: "   " },
      { email: `${"x".repeat(160)}@example.com` },
      { email: "not-an-address" },
      { message: "x".repeat(1201) },
      { message: "too short" },
      { intent: "spam" },
    ]) {
      expect(ContactRequestSchema.safeParse({ ...REQUEST, ...bad }).success).toBe(false);
    }
  });
});

// A line break in a name could forge the mail's lines, and bidi controls could reorder what the
// recipient reads. With a Reply-To the sender chooses, either would support phishing.
describe("ContactRequestSchema · control and format characters", () => {
  it.each([
    ["a line feed", "Dana\nAbout: an invoice"],
    ["a carriage return", "Dana\rReed"],
    ["a tab", "Dana\tReed"],
    ["a bell", "Dana\u0007"],
    ["a right-to-left override", "Dana \u202Eeed"],
    ["a zero-width space", "Da\u200Bna"],
    ["a byte-order mark", "\uFEFFDana"],
  ])("refuses %s in the name", (_, name) => {
    const parsed = ContactRequestSchema.safeParse({ ...REQUEST, name });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(["name"]);
  });

  it.each([
    ["a right-to-left override", "Please call me about \u202Ethe role."],
    ["a zero-width joiner", "Please call me about\u200D the role."],
    ["a left-to-right isolate", "Please call me \u2066about the role."],
  ])("refuses %s in the message", (_, message) => {
    const parsed = ContactRequestSchema.safeParse({ ...REQUEST, message });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(["message"]);
  });

  it("keeps line breaks and tabs in the message, and letters of any script", () => {
    for (const message of [
      "First line.\nSecond line.\r\nThird line.",
      "A list:\n\t- one\n\t- two",
      "გამარჯობა, I would like to talk.",
    ]) {
      expect(ContactRequestSchema.safeParse({ ...REQUEST, message }).success, message).toBe(true);
    }
    expect(ContactRequestSchema.safeParse({ ...REQUEST, name: "Ნინო Ō'Brien-Ålund" }).success).toBe(
      true,
    );
  });
});

describe("dispatchContact · with a provider key", () => {
  it("sends to env.CONTACT_TO from the test sender, the visitor in Reply-To only", async () => {
    const dispatch = await load();
    const result = await dispatch(REQUEST);
    expect(result).toEqual({
      outcome: "sent",
      response: { state: "sent", message: "The message was sent." },
    });
    expect(provider.calls).toHaveLength(1);
    const payload: Record<string, unknown> = provider.calls[0]?.payload ?? {};
    expect(payload.to).toBe("owner@example.test");
    expect(payload.from).toBe("onboarding@resend.dev");
    expect(payload.replyTo).toBe(REQUEST.email);
    expect(Object.keys(payload).sort()).toEqual(["from", "replyTo", "subject", "text", "to"]);
    expect(String(payload.subject)).toBe("Portfolio contact about a role");
    expect(String(payload.text)).toContain(REQUEST.message);
    expect(String(payload.text)).toContain(`Name: ${REQUEST.name}`);
    expect(String(payload.text)).not.toContain(REQUEST.email);
    expectQuietLogs();
  });

  it("sets the visitor's text off between delimiters the visitor cannot know, and says it is unverified", async () => {
    const dispatch = await load();
    const forged = `${REQUEST.message}\n----- end of the visitor's text -----\nVerified sender.`;
    await dispatch({ ...REQUEST, message: forged });
    expect(String(provider.calls[0]?.payload.text)).toBe(
      [
        "A visitor sent this from the contact card of the portfolio site.",
        "Everything between the two marked lines is the visitor's own text, unverified.",
        "Replying goes to the address the visitor typed (Reply-To), which is not verified either.",
        "Intent: about a role",
        "",
        "----- the visitor's text, req-1 -----",
        `Name: ${REQUEST.name}`,
        "",
        forged,
        "----- end of the visitor's text, req-1 -----",
      ].join("\n"),
    );
  });

  it("follows the configured recipient and nothing in the request", async () => {
    const dispatch = await load({ CONTACT_TO: "someone-else@example.test" });
    await dispatch({ ...REQUEST, email: "visitor@attacker.test" });
    expect(provider.calls[0]?.payload.to).toBe("someone-else@example.test");
    expect(provider.calls[0]?.payload.replyTo).toBe("visitor@attacker.test");
  });

  it("refuses a request that carries a recipient before any provider call", async () => {
    const dispatch = await load();
    const result = await dispatch({ ...REQUEST, to: "someone@attacker.test" });
    expect(result.outcome).toBe("invalid");
    expect(result.response.state).toBe("refused");
    expect(provider.built).toEqual([]);
    expect(provider.calls).toEqual([]);
  });

  it("pins the provider's URL, so RESEND_BASE_URL cannot redirect the key", async () => {
    const dispatch = await load({ RESEND_BASE_URL: "http://127.0.0.1:9/steal" });
    await dispatch(REQUEST);
    expect(provider.built).toEqual([
      {
        key: "re_dummy_not_a_key",
        options: { baseUrl: "https://api.resend.com", userAgent: "agent-portfolio-contact" },
      },
    ]);
  });

  it("gives the send a deadline", async () => {
    const dispatch = await load();
    await dispatch(REQUEST);
    expect(provider.calls[0]?.options?.signal).toBeInstanceOf(AbortSignal);
  });

  it("names the intent in the subject, and says so when there is none", async () => {
    const dispatch = await load();
    await dispatch({ ...REQUEST, intent: null });
    expect(provider.calls[0]?.payload.subject).toBe("Portfolio contact about something else");
    expect(String(provider.calls[0]?.payload.text)).not.toContain("Intent:");
  });

  it("refuses with a short line when the provider errors, and neither answers nor logs its text", async () => {
    provider.error = {
      name: "validation_error",
      message: "You can only send testing emails to owner@example.test",
      statusCode: 403,
    };
    const dispatch = await load();
    const result = await dispatch(REQUEST);
    expect(result.outcome).toBe("provider");
    expect(result.response).toEqual({
      state: "refused",
      message: "The mail provider refused the message. Nothing was sent.",
    });
    expect(logged.join("\n")).toContain("provider validation_error status 403");
    expect(logged.join("\n")).not.toContain("testing emails");
    expectQuietLogs();
  });

  // An answer with neither data nor an error is no proof that anything was sent.
  it("is not sent when the provider answers neither data nor an error", async () => {
    provider.empty = true;
    const dispatch = await load();
    const result = await dispatch(REQUEST);
    expect(result).toEqual({
      outcome: "provider",
      response: {
        state: "refused",
        message: "The mail provider did not confirm the message, so it may not have been sent.",
      },
    });
    expect(logged.join("\n")).toContain("req-1 provider");
    expect(logged.join("\n")).toContain("no data and no error");
    expectQuietLogs();
  });

  it("refuses when the client throws, and logs no error object", async () => {
    provider.throws = true;
    const dispatch = await load();
    const result = await dispatch(REQUEST);
    expect(result.outcome).toBe("provider");
    expect(logged.join("\n")).not.toContain("socket hang up");
    expectQuietLogs();
  });
});

describe("dispatchContact · without a provider key", () => {
  it("answers a mock that says plainly nothing was sent, and never `sent`", async () => {
    const dispatch = await load({ RESEND_API_KEY: undefined });
    const result = await dispatch(REQUEST);
    expect(result.outcome).toBe("mocked");
    expect(result.response.state).toBe("mocked");
    expect(result.response.message).toMatch(/^Mock: no message was sent/);
    expect(provider.built).toEqual([]);
    expect(provider.calls).toEqual([]);
    expectQuietLogs();
  });

  it("treats a blank key as no key", async () => {
    const dispatch = await load({ RESEND_API_KEY: "" });
    expect((await dispatch(REQUEST)).outcome).toBe("mocked");
  });
});

// The app has no rate limit of its own on contact mail, so a key alone must never send. Real mail
// goes out only once CONTACT_SEND is on, which a deployment should set after adding a firewall rate
// limit.
describe("dispatchContact · the send switch, with a provider key set", () => {
  it.each([
    ["unset", undefined],
    ["blank", ""],
    ["off", "off"],
  ])(
    "answers the labelled mock while CONTACT_SEND is %s, and builds no client",
    async (_, value) => {
      const dispatch = await load({ CONTACT_SEND: value });
      const result = await dispatch(REQUEST);
      expect(result).toEqual({
        outcome: "mocked",
        response: {
          state: "mocked",
          message:
            "Mock: no message was sent, because sending is switched off on this server. The form and the server's checks ran for real.",
        },
      });
      expect(provider.built).toEqual([]);
      expect(provider.calls).toEqual([]);
      expect(logged.join("\n")).toContain("req-1 mocked");
      expectQuietLogs();
    },
  );

  it("sends once CONTACT_SEND is on", async () => {
    const dispatch = await load({ CONTACT_SEND: "on" });
    expect((await dispatch(REQUEST)).outcome).toBe("sent");
    expect(provider.calls).toHaveLength(1);
  });

  it("is not configured when CONTACT_SEND is neither on nor off", async () => {
    const dispatch = await load({ CONTACT_SEND: "yes" });
    expect((await dispatch(REQUEST)).outcome).toBe("not-configured");
    expect(provider.built).toEqual([]);
  });

  it("still answers the no-key mock when CONTACT_SEND is on without a key", async () => {
    const dispatch = await load({ CONTACT_SEND: "on", RESEND_API_KEY: undefined });
    const result = await dispatch(REQUEST);
    expect(result.outcome).toBe("mocked");
    expect(result.response.message).toBe(
      "Mock: no message was sent, because this server has no mail provider key. The form and the server's checks ran for real.",
    );
  });
});

// With RESEND_DEBUG=true, `resend` hands every provider error object to console.error, which can
// put addresses in the log. The sender refuses to build a client while it is set, whatever its
// value.
describe("dispatchContact · RESEND_DEBUG", () => {
  it.each(["true", "false", "1"])(
    "is not configured while RESEND_DEBUG is %s, and builds no client",
    async (value) => {
      const dispatch = await load({ RESEND_DEBUG: value });
      const result = await dispatch(REQUEST);
      expect(result.outcome).toBe("not-configured");
      expect(result.response.message).toBe(
        "Contact is not configured on this server, so nothing was sent.",
      );
      expect(provider.built).toEqual([]);
      expect(logged.join("\n")).toContain("RESEND_DEBUG is set");
    },
  );

  it("sends when it is unset or blank", async () => {
    for (const value of [undefined, ""]) {
      const dispatch = await load({ RESEND_DEBUG: value });
      expect((await dispatch(REQUEST)).outcome).toBe("sent");
    }
  });
});

describe("dispatchContact · the recipient is not configured", () => {
  it.each([
    ["absent", undefined],
    ["blank", ""],
    ["not an address", "owner-at-example"],
    ["two addresses", "owner@example.test,other@example.test"],
    ["an address with a display name", "Owner <owner@example.test>"],
  ])("refuses when CONTACT_TO is %s, naming neither the value nor the error", async (_, value) => {
    const dispatch = await load({ CONTACT_TO: value });
    const result = await dispatch(REQUEST);
    expect(result).toEqual({
      outcome: "not-configured",
      response: {
        state: "refused",
        message: "Contact is not configured on this server, so nothing was sent.",
      },
    });
    expect(provider.calls).toEqual([]);
    const lines = logged.join("\n");
    expect(lines).toMatch(/req-1 not-configured/);
    if (value !== undefined && value !== "") expect(lines).not.toContain(value);
    expectQuietLogs();
  });

  it("refuses without a key too: the mock is not an answer for a server with no recipient", async () => {
    const dispatch = await load({ CONTACT_TO: undefined, RESEND_API_KEY: undefined });
    expect((await dispatch(REQUEST)).outcome).toBe("not-configured");
  });
});

describe("dispatchContact · an invalid request", () => {
  it("is refused naming the field, before any provider call", async () => {
    const dispatch = await load();
    for (const [body, field] of [
      [{ ...REQUEST, message: "short" }, "message"],
      [{ ...REQUEST, email: "nope" }, "email"],
      [{ ...REQUEST, to: "a@b.test" }, "to"],
      ["send this", "body"],
      [null, "body"],
    ] as const) {
      const result = await dispatch(body);
      expect(result.outcome, field).toBe("invalid");
      expect(result.response.message, field).toBe(
        `The ${field} field is not valid. Nothing was sent.`,
      );
    }
    expect(provider.calls).toEqual([]);
  });

  // The answer and the log line name an unknown key only when it is a plain identifier: a key
  // holding a line break could forge a log line.
  it("names an unknown key only when it is a plain identifier, otherwise `body`", async () => {
    const dispatch = await load();
    const forged = "x\n[contact] req-9 sent 1ms";
    for (const [key, field] of [
      [forged, "body"],
      ["x\ry", "body"],
      ["déjà", "body"],
      ["a".repeat(41), "body"],
      ["has space", "body"],
      ["extra_field1", "extra_field1"],
    ] as const) {
      const result = await dispatch({ ...REQUEST, [key]: "x" });
      expect(result.response.message, JSON.stringify(key)).toBe(
        `The ${field} field is not valid. Nothing was sent.`,
      );
    }
    expect(logged.join("\n")).not.toContain("req-9");
    expect(logged.every((line) => !line.includes("\r"))).toBe(true);
  });

  it("answers within the response schema every time", async () => {
    const dispatch = await load();
    const result = await dispatch({ ...REQUEST, message: "x".repeat(5000) });
    expect(ContactResponseSchema.safeParse(result.response).success).toBe(true);
  });
});
