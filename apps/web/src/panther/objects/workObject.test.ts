import { MessageId, OrchestrationMessageContext } from "@t3tools/contracts";
import {
  formatComposerContextReference,
  projectComposerContextForProvider,
} from "@t3tools/shared/composerContextReferences";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { fitWorkObject, readWorkObject, workObjectRecord, workObject } from "./workObject";

const decodeContext = Schema.decodeUnknownSync(OrchestrationMessageContext);

const message = workObject({
  kind: "slack-message",
  title: "Kit: Shipped a fix for Landmark recorder results",
  ref: {
    id: "slack:C0ASGRH6Q4U:1797005357.272869",
    kind: "slack-message",
    title: "Kit: Shipped a fix for Landmark recorder results",
  },
  body: "Shipped a fix for Landmark recorder results.",
  details: {
    source: "#agent-questions",
    author: "Kit",
    at: "2026-12-11T22:09:17.000Z",
    thread: [{ author: "Sam", body: "Nice, which county?" }],
  },
});

describe("workObjectRecord", () => {
  it.each([
    [
      "11bca6ae-1890-4262-b06c-40dcc7b92b11",
      "title-commitments",
      "11bca6ae-1890-4262-b06c-40dcc7b92b11",
    ],
    ["42", "tc", "#42"],
  ])("uses the complete identifier for an existing commitment item %s", (id, path, identifier) => {
    const title = `Title commitment ${identifier}`;
    const link = `https://app.titlecat.com/${path}/${id}`;
    const item = {
      kind: "titlecat-record",
      source: "TitleCat",
      title: `Title commitment ${id.slice(0, 8)}`,
      id: `titlecat-record:commitment:${id}`,
      body: "",
      link,
    };
    const record = workObjectRecord(item);
    expect(readWorkObject(item)).toMatchObject({ _tag: "Some", value: { title } });
    expect(
      projectComposerContextForProvider({
        text: formatComposerContextReference(record),
        records: [record],
      }),
    ).toContain(JSON.stringify({ title, reference: link, archive: "[private]" }));
  });

  it("sends a title and an independent reference for each excerpt", () => {
    const records = [
      workObjectRecord(message),
      workObjectRecord({ ...message, body: "A second excerpt" }),
    ];
    expect(records[0]!.contextId).not.toEqual(records[1]!.contextId);
    const text = records.map(formatComposerContextReference).join(" ");
    expect(text).not.toContain("Landmark");
    const context = decodeContext({ version: 1, records });
    expect(context.records).toHaveLength(2);
    const projected = projectComposerContextForProvider({
      text,
      records: context.records,
      messageId: MessageId.make("attached-message"),
    });
    expect(projected).not.toContain("Nice, which county?");
    expect(projected).not.toContain("A second excerpt");
    expect(projected).toContain(JSON.stringify(message.title));
    for (const { contextId } of records)
      expect(projected).toContain(
        JSON.stringify({ tool: "t3_work_item_read", messageId: "attached-message", contextId }),
      );
    expect(projected.match(/archive="\[private\]"/g)).toHaveLength(2);
  });

  it("preserves the end of a complete source for draft preview and file delivery", () => {
    const body = "very long meeting ".repeat(9000) + "last statement";
    const draft = workObjectRecord({ ...message, kind: "granola-note", complete: true, body });
    expect(draft).toMatchObject({ payload: { archive: "[private]", complete: true, body } });
    expect(formatComposerContextReference(draft)).not.toContain("last statement");
  });

  it("preserves staff-wide CRM metadata and honors explicit privacy even in clipped text", () => {
    for (const staffWide of [false, undefined]) {
      const record = workObjectRecord({ ...message, kind: "crm-issue", staffWide });
      expect(JSON.stringify(record)).toContain("[private]");
    }
    const record = workObjectRecord({ ...message, kind: "crm-issue", staffWide: true });
    expect(JSON.stringify(record)).not.toContain("[private]");
    const marked = workObjectRecord({
      ...message,
      kind: "crm-issue",
      staffWide: true,
      body: "x".repeat(90_000) + "[private]",
    });
    expect(JSON.stringify(marked)).toContain("[private]");
    expect(decodeContext({ version: 1, records: [marked] }).records).toHaveLength(1);
  });

  it("bounds oversized metadata, escaped fields and large per-item payloads", () => {
    const large = {
      ...message,
      fields: [{ label: "Notes", value: "…".repeat(90_000) }],
      body: "\u0000".repeat(60_000),
    };
    const record = workObjectRecord(large);
    expect(decodeContext({ version: 1, records: [record] }).records).toHaveLength(1);
    expect(JSON.stringify(fitWorkObject(large, 2_000)).length).toBeLessThanOrEqual(2_000);
  });
});

describe("fitWorkObject", () => {
  it("drops the oldest replies, then cuts the body, to fit", () => {
    const long = workObject({
      kind: "email",
      title: "Big thread",
      ref: null,
      body: "x\n".repeat(20_000),
      details: {
        thread: Array.from({ length: 50 }, (_, index) => ({
          author: "A",
          body: `reply ${index} ${"y".repeat(500)}`,
        })),
      },
    });
    const fitted = fitWorkObject(long, 10_000);
    expect(JSON.stringify(fitted).length).toBeLessThanOrEqual(10_000);
    expect(fitted.thread?.at(-1)?.body.startsWith("reply 49")).toBe(true);
  });
});
