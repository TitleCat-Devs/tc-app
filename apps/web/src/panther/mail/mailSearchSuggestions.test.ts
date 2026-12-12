import { describe, expect, it } from "vite-plus/test";

import type { ThreadSummary } from "./mailModel";
import { mailSearchIndex, mailSuggestions } from "./mailSearchSuggestions";

const me = "me@example.org";
const thread: ThreadSummary = {
  id: "inbox",
  date: 1,
  subject: 'Order "C" \\ update',
  participants: "Jamie Lee",
  avatar: { email: "Jamie+orders@example.org", name: "Jamie Lee" },
  labelIds: ["INBOX"],
  snippet: "Confidential memo",
  messageCount: 1,
  historyId: "1",
  itemId: null,
  lastMessageId: "a",
  hasAttachment: false,
};

describe("personal mail suggestions", () => {
  it("completes only the final operand and quotes subjects from mail as a single phrase", () => {
    const index = mailSearchIndex(me, undefined, [thread]);
    expect(mailSuggestions('is:unread subject:"Order', index)[0]).toMatchObject({
      kind: "subject",
      query: 'is:unread subject:"Order \\"C\\" \\\\ update"',
    });
    expect(mailSuggestions('subject:"weekly review" to:"jam le', index)[0]).toMatchObject({
      kind: "person",
      query: 'subject:"weekly review" to:Jamie+orders@example.org',
    });
    expect(mailSuggestions("has:attachment fr", index)[0]).toMatchObject({
      kind: "filter",
      query: "has:attachment from:",
    });
    expect(mailSuggestions("is:unread jam", index)[0]).toMatchObject({
      kind: "person",
      query: "is:unread {from:Jamie+orders@example.org to:Jamie+orders@example.org}",
    });
  });

  it("keeps local matches narrow, merges contacts by email and leaves the raw search available", () => {
    const people = new Map([
      ["jamie+orders@example.org", { name: "Jamie Lee", photo: undefined }],
      ["sam@example.org", { name: "Sam Lee", photo: undefined }],
    ]);
    const index = mailSearchIndex(me, people, [thread], [thread]);
    expect(mailSuggestions("Jamie Lee", index)).toMatchObject([
      { kind: "person", query: "{from:Jamie+orders@example.org to:Jamie+orders@example.org}" },
      { kind: "thread", thread: { id: "inbox" } },
      { kind: "search", query: "Jamie Lee" },
    ]);
    expect(mailSuggestions("from:sam", index)[0]).toMatchObject({ query: "from:sam@example.org" });
    expect(mailSuggestions("memo", index)).toEqual([{ kind: "search", query: "memo" }]);
  });

  it("excludes unsent drafts, junk, self and addresses that could add query operators", () => {
    const index = mailSearchIndex(me, undefined, [
      { ...thread, id: "draft", labelIds: ["DRAFT"], messageCount: 0 },
      { ...thread, id: "trash", labelIds: ["TRASH"] },
      { ...thread, id: "spam", labelIds: ["SPAM"] },
      { ...thread, id: "self", avatar: { name: "Me", email: me } },
      { ...thread, id: "bad", avatar: { name: "Bad", email: "a@b.org} OR {in:anywhere" } },
    ]);
    expect(index.threads.map(({ thread }) => thread.id)).toEqual(["self", "bad"]);
    expect(index.contacts).toEqual([]);
  });
});
