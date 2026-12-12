import { describe, expect, it } from "vite-plus/test";

import type { GmailMessagePart } from "./gmailApi";
import {
  bytesToBase64Url,
  decodeEncodedWords,
  extractMessageContent,
  parseAddressList,
  splitQuotedText,
} from "./mime";

const b64 = (text: string) => bytesToBase64Url(new TextEncoder().encode(text));

describe("extractMessageContent", () => {
  it("picks text and html from nested multipart and lists attachments and cid images", () => {
    const payload: GmailMessagePart = {
      mimeType: "multipart/mixed",
      parts: [
        {
          mimeType: "multipart/related",
          parts: [
            {
              mimeType: "multipart/alternative",
              parts: [
                {
                  mimeType: "text/plain",
                  headers: [{ name: "Content-Type", value: 'text/plain; charset="UTF-8"' }],
                  body: { size: 9, data: b64("Grüße 👋") },
                },
                {
                  mimeType: "text/html",
                  headers: [{ name: "Content-Type", value: "text/html; charset=UTF-8" }],
                  body: { size: 30, data: b64('<p>Hi</p><img src="cid:logo@x">') },
                },
              ],
            },
            {
              partId: "0.1",
              mimeType: "image/png",
              filename: "",
              headers: [
                { name: "Content-ID", value: "<logo@x>" },
                { name: "Content-Disposition", value: "inline" },
              ],
              body: { size: 120, attachmentId: "att-logo" },
            },
          ],
        },
        {
          partId: "1",
          mimeType: "application/pdf",
          filename: "Order form.pdf",
          headers: [
            { name: "Content-Disposition", value: 'attachment; filename="Order form.pdf"' },
          ],
          body: { size: 2048, attachmentId: "att-pdf" },
        },
      ],
    };
    const content = extractMessageContent(payload);
    expect(content.text).toBe("Grüße 👋");
    expect(content.html).toBe('<p>Hi</p><img src="cid:logo@x">');
    expect(content.attachments).toEqual([
      expect.objectContaining({ contentId: "logo@x", inline: true, attachmentId: "att-logo" }),
      expect.objectContaining({ filename: "Order form.pdf", inline: false, size: 2048 }),
    ]);
  });

  it("decodes non-UTF-8 charsets and defers bodies Gmail did not inline", () => {
    const latin1 = bytesToBase64Url(Uint8Array.from([0x63, 0x61, 0x66, 0xe9])); // "café"
    const content = extractMessageContent({
      mimeType: "multipart/alternative",
      parts: [
        {
          mimeType: "text/plain",
          headers: [{ name: "Content-Type", value: "text/plain; charset=ISO-8859-1" }],
          body: { size: 4, data: latin1 },
        },
        {
          mimeType: "text/html",
          headers: [{ name: "Content-Type", value: "text/html; charset=windows-1252" }],
          body: { size: 900_000, data: "", attachmentId: "big-html" },
        },
      ],
    });
    expect(content.text).toBe("café");
    expect(content.html).toBeNull();
    expect(content.pendingBodies).toEqual([
      { mimeType: "text/html", attachmentId: "big-html", size: 900_000, charset: "windows-1252" },
    ]);
  });
});

describe("headers", () => {
  it("parses quoted names, commas inside quotes and bare addresses", () => {
    expect(parseAddressList('"Ellis, Jordan" <jordan@pinecrest.com>, priya@cascade.com')).toEqual([
      { name: "Ellis, Jordan", email: "jordan@pinecrest.com" },
      { name: "", email: "priya@cascade.com" },
    ]);
  });

  it("decodes RFC 2047 B and Q words, joining adjacent words", () => {
    expect(decodeEncodedWords("=?UTF-8?B?R3LDvMOfZQ==?= =?UTF-8?Q?_aus_M=C3=BCnchen?=")).toBe(
      "Grüße aus München",
    );
  });
});

describe("splitQuotedText", () => {
  it("folds the attribution and quoted lines after the reply", () => {
    const text =
      "Sounds good.\n\nOn Wed, Dec 2, 2026 at 3:04 PM Jordan Ellis <j@x.com>\nwrote:\n> Can we add Jefferson?\n> Thanks\n";
    expect(splitQuotedText(text)).toEqual({
      body: "Sounds good.",
      quoted:
        "On Wed, Dec 2, 2026 at 3:04 PM Jordan Ellis <j@x.com>\nwrote:\n> Can we add Jefferson?\n> Thanks",
    });
  });

  it("folds an Outlook original-message block and leaves unquoted text alone", () => {
    expect(splitQuotedText("Yes.\n-----Original Message-----\nFrom: A").quoted).toBe(
      "-----Original Message-----\nFrom: A",
    );
    expect(splitQuotedText("Plain note\nwith two lines").quoted).toBeNull();
  });
});
