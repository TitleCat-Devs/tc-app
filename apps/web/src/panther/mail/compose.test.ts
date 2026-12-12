import { describe, expect, it, vi } from "vite-plus/test";

import { workObjectRecord } from "../objects/workObject";
import { MAIL_DRAFT_PROMPT, mailThreadObject, sharedMailObject } from "./agentPrompt";
import { buildMimeMessage, deriveReply, encodeHeaderText, encodeRawMessage } from "./compose";
import { getAttachment } from "./gmailApi";
import { gmailThreadRef } from "./mailModel";
import { base64UrlToBytes, decodeEncodedWords, type ParsedMessage } from "./mime";
import { sharedMailbox, supportRecipients, type SupportReply } from "./sharedMail";
import { supportDelivery, supportSave } from "./supportDraft";

vi.mock(import("./gmailApi"), () => ({ getAttachment: vi.fn() }));

describe("Support drafts", () => {
  const sender = "support@example.com";
  const reply: SupportReply = {
    threadId: "thread",
    latestId: "newest",
    mode: "replyAll",
    message: {
      id: "original",
      from: "Notifications <noreply@example.com>",
      reply_to: "Customer <customer@example.org>",
      to: sender,
      cc: "Customer@example.org, Support@example.com, info@example.org",
      subject: "Re: County",
      snippet: "",
      date: 0,
    },
  };
  const fields = { ...supportRecipients(sender, reply), body: "A & B\n<hello>" };

  it("replies to the customer behind a rewritten Support From and keeps teammates only on reply-all", () => {
    const message = {
      ...reply.message,
      from: "Support <SUPPORT@example.com>",
      to: "Support@example.com, teammate@example.com, help@example.com",
      cc: "Customer@example.org, TEAMMATE@example.com, info@example.org",
      reply_to:
        'Group: HELP@example.com, "Doe, Jane" <customer@example.org>, CUSTOMER@example.org;',
      support_aliases: ["help@example.com"],
    };
    expect(supportRecipients(sender, { ...reply, message, mode: "reply" })).toMatchObject({
      to: "customer@example.org",
      cc: "",
    });
    for (const direction of ["inbound", "outbound"] as const) {
      expect(
        supportRecipients(sender, { ...reply, message: { ...message, direction } }),
      ).toMatchObject({
        to: "customer@example.org",
        cc: "teammate@example.com, info@example.org",
      });
    }
  });

  it("follows outbound direction even for a teammate's copy and excludes Support aliases", () => {
    const message = {
      ...reply.message,
      direction: "outbound" as const,
      from: "teammate@example.com",
      to: "client@example.org, SUPPORT@example.com",
      cc: "Client@example.org, Help@example.com, partner@example.org",
      reply_to: "help@example.com",
      support_aliases: ["help@example.com"],
    };
    expect(supportRecipients(sender, { ...reply, message })).toMatchObject({
      to: "client@example.org",
      cc: "partner@example.org",
    });
  });

  it("falls back to a real sender and never seeds a reply-all to only bystanders", () => {
    const message = {
      ...reply.message,
      direction: "inbound" as const,
      from: "customer@example.org",
      reply_to: "Support@example.com, Bad <broken>, invalid@, a@@b.test",
      to: "teammate@example.com",
      cc: "no@domain, <>, Support@example.com",
    };
    expect(supportRecipients(sender, { ...reply, message })).toMatchObject({
      to: "customer@example.org",
      cc: "teammate@example.com",
    });
    for (const from of ["", "Bad <oops>", sender]) {
      expect(supportRecipients(sender, { ...reply, message: { ...message, from } })).toMatchObject({
        to: "",
        cc: "",
      });
    }
  });

  it("uses Reply-To, omits Support and duplicates, and distinguishes the reply target from the latest message", async () => {
    const file = new File(["abc"], "note.txt");
    const created = await supportSave(fields, null, reply, [file], "req");
    expect(created).toEqual({
      requestId: "req",
      to: "customer@example.org",
      cc: "info@example.org",
      bcc: "",
      subject: "Re: County",
      body: "<div>A &amp; B<br>&lt;hello&gt;</div>",
      files: [{ name: "note.txt", data: "YWJj" }],
      sourceActivityId: "original",
      contextActivityId: "newest",
    });
  });

  it("edits only the plain body and keeps attachment identities even for duplicate names", async () => {
    const attachments = ["a", "b"].map((id) => ({ id, name: "report", size: null }));
    const saved = {
      ...fields,
      id: "draft",
      revision: "7",
      editable: true,
      reply_to: "original",
      thread_id: "thread",
      html: "<div>Original</div><div data-titlecat-signature>Signature</div>",
      files: ["report", "report"],
      attachments,
      pending_attempt: null,
    };
    const edit = await supportSave(fields, saved, null, [], "req", attachments.slice(1));
    expect(edit).toEqual({
      requestId: "req",
      to: fields.to,
      cc: fields.cc,
      bcc: "",
      subject: fields.subject,
      version: 7,
      bodyText: fields.body,
      retainedAttachmentIds: ["b"],
    });
    await expect(
      supportSave(fields, { ...saved, pending_attempt: "busy" }, null, [], "req"),
    ).rejects.toThrow();
  });

  it("reconciles an overlapping send with the server's pending attempt and never trusts a contradictory receipt", () => {
    const attempt = { version: 3, attemptId: "mine" };
    expect(
      supportDelivery({ state: "unconfirmed", sent: false, pending_attempt: "other" }, attempt),
    ).toMatchObject({ state: "pending", attempt: { version: 3, attemptId: "other" } });
    expect(supportDelivery({ state: "sent", sent: false }, attempt)).toMatchObject({
      state: "pending",
      attempt,
    });
  });
});

function message(overrides: Partial<ParsedMessage> = {}): ParsedMessage {
  return {
    id: "m1",
    threadId: "t1",
    labelIds: ["INBOX"],
    snippet: "",
    date: new Date("2026-12-02T15:04:00Z"),
    from: { name: "Jordan Ellis", email: "jordan@pinecrest.com" },
    to: [{ name: "Sam", email: "sam@titlecat.com" }],
    cc: [
      { name: "", email: "ops@pinecrest.com" },
      { name: "Sam", email: "SAM@titlecat.com" },
    ],
    bcc: [],
    replyTo: [],
    subject: "Jefferson County",
    messageId: "<abc@pinecrest.com>",
    inReplyTo: undefined,
    references: "<root@pinecrest.com>",
    content: { text: "Can we add Jefferson?", html: null, attachments: [], pendingBodies: [] },
    ...overrides,
  };
}

function decodeBase64Body(mime: string, afterHeader: string) {
  const section = mime.split(afterHeader)[1]!.split("\r\n\r\n")[1]!.split("\r\n--")[0]!;
  return new TextDecoder().decode(base64UrlToBytes(section.replace(/\r\n/g, "")));
}

describe("buildMimeMessage", () => {
  it("encodes UTF-8 headers, threading headers and attachments as multipart/mixed", () => {
    const mime = buildMimeMessage(
      {
        to: [{ name: "Jürgen Ö", email: "j@x.de" }],
        cc: [{ name: "Ellis, Jordan", email: "jordan@pinecrest.com" }],
        bcc: [{ name: "", email: "audit@titlecat.com" }],
        subject: "Re: Grüße\r\nBcc: injected@evil.com",
        text: "Hallo 👋\nZeile 2",
        inReplyTo: "<abc@x>",
        references: "<root@x> <abc@x>",
        attachments: [
          {
            filename: "Bericht März.pdf",
            mimeType: "application/pdf",
            bytes: Uint8Array.of(1, 2, 3),
          },
        ],
      },
      "BOUNDARY",
    );
    const [head] = mime.split("\r\n\r\n");
    expect(head).toContain('Cc: "Ellis, Jordan" <jordan@pinecrest.com>');
    expect(head).toContain("Bcc: audit@titlecat.com");
    expect(head).toContain("In-Reply-To: <abc@x>\r\nReferences: <root@x> <abc@x>");
    expect(head).toContain('Content-Type: multipart/mixed; boundary="BOUNDARY"');
    expect(head).not.toMatch(/^Bcc: injected/m);
    const subject = /^Subject: (.*(?:\r\n .*)*)/m.exec(head!)![1]!.replace(/\r\n /g, " ");
    expect(decodeEncodedWords(subject)).toBe("Re: Grüße Bcc: injected@evil.com");
    expect(decodeEncodedWords(/^To: (.*)/m.exec(head!)![1]!)).toBe("Jürgen Ö <j@x.de>");
    expect(decodeBase64Body(mime, "Content-Type: text/plain; charset=UTF-8")).toBe(
      "Hallo 👋\r\nZeile 2",
    );
    expect(mime).toContain("filename*=UTF-8''Bericht%20M%C3%A4rz.pdf");
    expect(mime.trimEnd().endsWith("--BOUNDARY--")).toBe(true);
    expect(encodeRawMessage(mime)).not.toMatch(/[+/=]/);
  });

  it("folds long non-ASCII headers into encoded words under 76 characters", () => {
    const encoded = encodeHeaderText("Ü".repeat(80));
    for (const line of encoded.split("\r\n")) expect(line.trim().length).toBeLessThanOrEqual(75);
    expect(decodeEncodedWords(encoded.replace(/\r\n /g, " "))).toBe("Ü".repeat(80));
  });
});

describe("deriveReply", () => {
  const me = ["sam@titlecat.com"];

  it("replies to the sender and chains Message-ID onto References", () => {
    const seed = deriveReply(message(), "reply", me, "UTC");
    expect(seed.to).toEqual([{ name: "Jordan Ellis", email: "jordan@pinecrest.com" }]);
    expect(seed.cc).toEqual([]);
    expect(seed.subject).toBe("Re: Jefferson County");
    expect(seed.inReplyTo).toBe("<abc@pinecrest.com>");
    expect(seed.references).toBe("<root@pinecrest.com> <abc@pinecrest.com>");
    expect(seed.threadId).toBe("t1");
    expect(seed.text).toContain(
      "Jordan Ellis <jordan@pinecrest.com> wrote:\n> Can we add Jefferson?",
    );
  });

  it("reply-all keeps other recipients, drops my own address in any case", () => {
    const seed = deriveReply(
      message({ replyTo: [{ name: "", email: "orders@pinecrest.com" }] }),
      "replyAll",
      me,
    );
    expect(seed.to.map((address) => address.email)).toEqual(["orders@pinecrest.com"]);
    expect(seed.cc.map((address) => address.email)).toEqual(["ops@pinecrest.com"]);
  });

  it("replying to my own message goes back to its recipients", () => {
    const seed = deriveReply(
      message({
        from: { name: "Sam", email: "sam@titlecat.com" },
        replyTo: [{ name: "", email: "alternate@example.org" }],
        to: [{ name: "Jordan Ellis", email: "jordan@pinecrest.com" }],
        subject: "RE: Jefferson",
      }),
      "replyAll",
      me,
    );
    expect(seed.to).toEqual([{ name: "Jordan Ellis", email: "jordan@pinecrest.com" }]);
    expect(seed.cc.map((address) => address.email)).toEqual(["ops@pinecrest.com"]);
    expect(seed.subject).toBe("RE: Jefferson");
  });

  it("forwards with an empty recipient list and the original header block", () => {
    const seed = deriveReply(message(), "forward", me, "UTC");
    expect(seed.to).toEqual([]);
    expect(seed.subject).toBe("Fwd: Jefferson County");
    expect(seed.text).toContain(
      "---------- Forwarded message ---------\nFrom: Jordan Ellis <jordan@pinecrest.com>",
    );
  });
});

describe("email context", () => {
  it("keeps raw mail out of archives even when the conversation is available to staff", async () => {
    const accounts = { accounts: [], support: "desk@example.org" };
    const message = {
      id: "message",
      date: 1,
      from: "customer@example.org",
      to: accounts.support,
      cc: "",
      reply_to: "",
      subject: "Private subject",
      snippet: "",
      body: "Original message",
      files: [],
      truncated: false,
    };
    for (const mailbox of ["crm", "support"]) {
      const account = sharedMailbox(accounts, new URLSearchParams({ mailbox }))!;
      const object = await sharedMailObject(
        { account, threadId: "conversation", selected: [message], single: true },
        new AbortController().signal,
        vi.fn(),
      );
      expect(object.staffWide === true).toBe(mailbox === "crm");
      expect(workObjectRecord(object)).toMatchObject({
        payload: { id: "shared-mail:conversation", archive: "[private]", body: message.body },
      });
    }
  });

  it("keeps the original question, forwarded text and latest reply intact and excludes drafts from the conversation", async () => {
    const body = "Original question " + "x".repeat(75_000) + " last line";
    const original = message({
      id: "original",
      labelIds: ["INBOX", "CRM"],
      content: { text: body, html: null, attachments: [], pendingBodies: [] },
    });
    const text = "Final question?\n\nOn Mon, A wrote:\n> unique forwarded details";
    const latest = message({
      id: "latest",
      content: { text, html: null, attachments: [], pendingBodies: [] },
    });
    const draft = message({ id: "draft", labelIds: ["DRAFT"] });
    const ref = gmailThreadRef([original, latest], original.threadId);
    const object = await mailThreadObject(
      { messages: [original, latest, draft], myEmail: "sam@titlecat.com", ref },
      new AbortController().signal,
    );
    expect(object.id).toBe("email:root@pinecrest.com");
    expect(object.staffWide).not.toBe(true);
    expect(object.complete).toBe(true);
    expect(object.thread).toHaveLength(1);
    expect(object.thread?.[0]?.body).toContain(body);
    expect(object.body).toBe(text);
    expect(MAIL_DRAFT_PROMPT).toContain("Do not send anything.");
    await expect(
      mailThreadObject(
        { messages: [draft], myEmail: undefined, ref: null },
        new AbortController().signal,
      ),
    ).rejects.toThrow("no sent or received messages");
  });

  it("hydrates a large Gmail text part without fetching private attachments or exposing Bcc", async () => {
    const text = "Full original message";
    vi.mocked(getAttachment).mockResolvedValueOnce(btoa(text));
    const signal = new AbortController().signal;
    const pending = message({
      bcc: [{ name: "", email: "private@example.org" }],
      content: {
        text: null,
        html: null,
        pendingBodies: [
          { mimeType: "text/html", attachmentId: "html-copy", charset: undefined },
          { mimeType: "text/plain", attachmentId: "full-text", charset: "utf-8" },
        ],
        attachments: [
          {
            partId: "1",
            inline: false,
            size: 2,
            mimeType: "text/plain",
            filename: "note.txt",
            attachmentId: "secret-id",
          },
        ],
      },
    });
    const object = await mailThreadObject(
      { messages: [pending], myEmail: undefined, ref: null },
      signal,
    );
    expect(object.body).toBe(text);
    expect(getAttachment).toHaveBeenCalledExactlyOnceWith(pending.id, "full-text", signal);
    const asJson = JSON.stringify(object);
    expect(asJson).toContain("note.txt");
    expect(asJson).not.toContain("private@example.org");
    expect(asJson).not.toContain("secret-id");
  });
});
