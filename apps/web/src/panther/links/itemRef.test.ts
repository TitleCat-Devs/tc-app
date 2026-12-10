import { describe, expect, it } from "vite-plus/test";

import { calendarEventRef, emailItemRef, itemHref, slackMessageRef } from "./itemRef";

describe("item ids", () => {
  it("names an email thread by its root Message-ID in every mailbox", () => {
    const fullThread = [
      { messageId: "<root@acme.com>", references: undefined },
      { messageId: "<reply@acme.com>", references: "<root@acme.com>" },
    ];
    // Added at the second reply: this mailbox never had the first message.
    const joinedLate = [
      { messageId: "<late@acme.com>", references: "<root@acme.com> <reply@acme.com>" },
    ];
    expect(emailItemRef(fullThread, "gmail-a", "Renewal")?.id).toBe("email:root@acme.com");
    expect(emailItemRef(joinedLate, "gmail-b", "Renewal")?.id).toBe("email:root@acme.com");
    expect(emailItemRef([{ messageId: undefined, references: undefined }], "t", "x")).toBeNull();
  });

  it("uses shared ids for Slack and Calendar, and links back to the item", () => {
    const message = slackMessageRef("C123", "1712345678.000100", "Ana: hello");
    expect(message?.id).toBe("slack:C123:1712345678.000100");
    expect(itemHref(message!)).toBe("/slack?c=C123&at=p1712345678000100");
    expect(
      calendarEventRef({ id: "abc_20250101", iCalUID: "abc@google.com", summary: "Sync" })?.id,
    ).toBe("calendar:abc@google.com");
  });
});
