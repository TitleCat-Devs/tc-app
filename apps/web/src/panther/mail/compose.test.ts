import { describe, expect, it } from "vite-plus/test";

import { buildAgentDraftPrompt } from "./agentPrompt";
import { buildMimeMessage, deriveReply, encodeHeaderText, encodeRawMessage } from "./compose";
import { base64UrlToBytes, decodeEncodedWords, type ParsedMessage } from "./mime";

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

describe("buildAgentDraftPrompt", () => {
  it("keeps the newest message whole and drops older ones to fit the link limit", () => {
    const older = Array.from({ length: 6 }, (_, index) =>
      message({
        id: `m${index}`,
        content: { text: "x".repeat(3000), html: null, attachments: [], pendingBodies: [] },
      }),
    );
    const latest = message({
      id: "last",
      content: {
        text: "Final question?\n\nOn Mon, A wrote:\n> old",
        html: null,
        attachments: [],
        pendingBodies: [],
      },
    });
    const prompt = buildAgentDraftPrompt([...older, latest], "sam@titlecat.com", 4000);
    expect(prompt.length).toBeLessThanOrEqual(4000);
    expect(prompt).toContain("Final question?");
    expect(prompt).not.toContain("> old");
    expect(prompt).toContain("Do not send anything.");
  });
});
