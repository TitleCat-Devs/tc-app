import type { RunId, ScopedThreadRef } from "@t3tools/contracts";

// An opaque join key for a confirmed tool read and its published answer. Never an authorization.
export async function pantherTurnDigest(ref: ScopedThreadRef, runId: RunId) {
  try {
    const bytes = new TextEncoder().encode(
      JSON.stringify([ref.environmentId, ref.threadId, runId]),
    );
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
      "",
    );
  } catch {
    return undefined;
  }
}
