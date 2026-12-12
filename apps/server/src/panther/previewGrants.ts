import {
  AuthFilesystemReadScope,
  AuthPreviewOperateScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import type { PreviewManager } from "../preview/Manager.ts";

// Preview URLs are bearer grants. They can also occur in error messages, accessibility trees,
// console text and nested network entries. Leave page content and the actual loader untouched.
export function withoutPreviewGrants<T>(value: T): T;
export function withoutPreviewGrants(value: unknown): unknown {
  return redact(value, 0);
}

function redactText(text: string) {
  if (!text.includes("assets")) return text;
  return text.replace(/((?:\/|%2[fF])api(?:\/|%2[fF])assets(?:\/|%2[fF]))[\w.-]+/g, "$1redacted");
}

function redact(value: unknown, depth: number): unknown {
  if (typeof value === "string") return redactText(value);
  if (!value || typeof value !== "object") return value;
  // Evaluations can return arbitrary JSON, including deeply nested results.
  if (depth >= 80) return "[nested preview data]";
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [redactText(key), redact(field, depth + 1)]),
  );
}

// The Electron host needs the original URL to start a tab. An orchestration-only viewer
// may subscribe to that tab, but must not receive the file capability.
export function previewForSession(
  manager: PreviewManager["Service"],
  scopes: ReadonlyArray<AuthEnvironmentScope>,
): PreviewManager["Service"] {
  if (scopes.includes(AuthFilesystemReadScope) && scopes.includes(AuthPreviewOperateScope)) {
    return manager;
  }
  return {
    ...manager,
    open: (input) => Effect.map(manager.open(input), withoutPreviewGrants),
    resize: (input) => Effect.map(manager.resize(input), withoutPreviewGrants),
    adjust: (input) => Effect.map(manager.adjust(input), withoutPreviewGrants),
    list: (input) => Effect.map(manager.list(input), withoutPreviewGrants),
    events: Stream.map(manager.events, withoutPreviewGrants),
  };
}
