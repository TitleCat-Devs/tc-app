import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, OrchestrationMessageContext, ThreadId } from "@t3tools/contracts";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { fitWorkObject, sessionMessage, workObject } from "./workObject";

const decodeContext = Schema.decodeUnknownSync(OrchestrationMessageContext);
const session = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make("thread-1"));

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

describe("sessionMessage", () => {
  it("survives decoding, and the agent reads the item and the session's instructions", () => {
    const { text, context } = sessionMessage("what is this about?", [message, message], session);
    // Records that fail to decode are dropped silently, taking the item with them.
    const decoded = decodeContext(context);
    expect(decoded.records).toHaveLength(2);
    expect(text.startsWith("what is this about?\n\n[Kit: Shipped a fix")).toBe(true);

    const provider = projectComposerContextForProvider({ text, records: decoded.records });
    expect(provider).toContain('kind="panther-item"');
    expect(provider).toContain("Nice, which county?");
    expect(provider).toContain("This session is env-1/thread-1.");
    expect(provider).toContain("link_session_items");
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
