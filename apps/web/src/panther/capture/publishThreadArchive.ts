import {
  AuthFilesystemReadScope,
  PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES,
  type AssetResource,
  type ScopedThreadRef,
} from "@t3tools/contracts";

import { readEnvironmentScope } from "../../state/session";
import { collectThreadArchive } from "./archiveThreadPackets";
import { openThreadAsset } from "./openThreadAsset";
import {
  type ArchiveBase,
  type ArchivePacket,
  commitArchive,
  compareArchive,
  stageArchive,
} from "./threadArchiveApi";

const encoder = new TextEncoder();
const chunkBytes = 1024 * 1024;
const batchBytes = 4 * chunkBytes;
const batchKeys = 256;

async function digest(bytes: Uint8Array<ArrayBuffer>) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const packetKey = (op: string, target: string) => digest(encoder.encode(op + "\0" + target));

// Split long packets at content-defined boundaries. A cursor, timestamp or new event near
// the start of the snapshot must not shift all subsequent chunk hashes.
function* textParts(text: string) {
  const bytes = encoder.encode(text);
  let start = 0;
  let hash = 0;
  for (let i = 0; i < bytes.length; i++) {
    const value = bytes[i]!;
    hash = (hash << 1) + Math.imul(value + 1, 0x9e3779b1);
    const length = i + 1 - start;
    if (length >= chunkBytes || (length >= 32_768 && (hash & 0x1ffff) === 0)) {
      yield bytes.slice(start, i + 1);
      start = i + 1;
    }
  }
  if (start < bytes.length) yield bytes.slice(start);
}

async function* fileParts(response: Response, expectedSize: number | undefined) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing attachment");
  const expected = response.headers.get("content-encoding")
    ? null
    : response.headers.get("content-length");
  let size = 0;
  let offset = 0;
  let buffer: Uint8Array<ArrayBuffer> | undefined;
  try {
    for (;;) {
      // Only time out an idle source. Uploading the previous batch can take longer.
      let stalled = false;
      const timer = setTimeout(() => {
        stalled = true;
        void reader.cancel().catch(() => {});
      }, 45_000);
      const part = await reader.read().finally(() => clearTimeout(timer));
      if (stalled) throw new Error("Attachment timed out");
      if (part.done) break;
      size += part.value.byteLength;
      if (size > PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES) throw new Error("Attachment too large");
      let pos = 0;
      while (pos < part.value.byteLength) {
        buffer ??= new Uint8Array(chunkBytes);
        const length = Math.min(chunkBytes - offset, part.value.byteLength - pos);
        buffer.set(part.value.subarray(pos, pos + length), offset);
        pos += length;
        offset += length;
        if (offset === chunkBytes) {
          yield buffer;
          buffer = undefined;
          offset = 0;
        }
      }
    }
    if (
      (expected !== null && Number(expected) !== size) ||
      (expectedSize !== undefined && expectedSize !== size) ||
      (!size && expectedSize !== 0)
    )
      throw new Error("Incomplete attachment");
    if (buffer && offset) yield buffer.slice(0, offset);
  } finally {
    await reader.cancel();
  }
}

function writer(base: ArchiveBase, signal: AbortSignal, check: () => void) {
  const pending = new Map<string, Uint8Array<ArrayBuffer>>();
  const accepted = new Set<string>();
  let size = 0;
  async function flush(text: boolean) {
    if (!pending.size) return;
    check();
    const hashes = [...pending.keys()];
    const { missing } = await compareArchive(base, { hashes }, signal);
    const send = missing.map((hash) => {
      const data = pending.get(hash);
      if (!data) throw new Error("Invalid archive response");
      return data;
    });
    check();
    if (send.length) await stageArchive(base, send, text, signal);
    for (const hash of hashes) accepted.add(hash);
    pending.clear();
    size = 0;
  }
  async function append(data: Uint8Array<ArrayBuffer>, text: boolean) {
    check();
    const hash = await digest(data);
    if (!accepted.has(hash) && !pending.has(hash)) {
      const bytes = data.length + 4;
      if (size + bytes > batchBytes || pending.size >= batchKeys) await flush(text);
      pending.set(hash, data);
      size += bytes;
    }
    return hash;
  }
  return { append, flush };
}

export async function publishThreadArchive(
  ref: ScopedThreadRef,
  base: ArchiveBase,
  signal: AbortSignal,
  check: () => void,
) {
  const packets: ArchivePacket[] = [];
  const { append, flush } = writer(base, signal, check);
  const { sequence, assets, attachmentSizes } = await collectThreadArchive(
    ref,
    signal,
    async (op, target, encoded) => {
      const key = await packetKey(op, target);
      const hashes = [];
      for (const part of textParts(encoded)) hashes.push(await append(part, true));
      packets.push([key, hashes]);
    },
  );
  await flush(true);
  async function attach(resource: AssetResource, key: string) {
    const allowed = () =>
      resource._tag !== "media-file" ||
      readEnvironmentScope(ref.environmentId, AuthFilesystemReadScope);
    check();
    if (!allowed()) return false;
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), 45_000);
    const source = await openThreadAsset(
      ref,
      resource,
      AbortSignal.any([signal, deadline.signal]),
      PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES,
    ).finally(() => clearTimeout(timer));
    if (!source) return false;
    const hashes = [];
    const expected =
      resource._tag === "attachment" ? attachmentSizes.get(resource.attachmentId) : undefined;
    for await (const part of fileParts(source, expected)) {
      if (!allowed()) return false;
      hashes.push(await append(part, false));
    }
    packets.push([key, hashes]);
    return true;
  }
  let complete = true;
  const entries = [...assets];
  for (let offset = 0; offset < entries.length; offset += batchKeys) {
    const group = await Promise.all(
      entries.slice(offset, offset + batchKeys).map(async ([target, resource]) => ({
        key: await packetKey("attachment", target),
        resource,
      })),
    );
    // Rendered HTML and generated files can change under a stable ID. Only
    // user attachments may bypass the read. The chunk hashes still avoid repeat uploads.
    const immutable = group
      .filter(
        ({ resource }) =>
          resource._tag === "attachment" &&
          (resource.mimeType !== "text/html" || resource.disposition !== "inline"),
      )
      .map(({ key }) => key);
    check();
    const known = immutable.length
      ? (await compareArchive(base, { assets: immutable }, signal)).available
      : [];
    for (const { key, resource } of group) {
      if (resource._tag === "attachment" && known.includes(key)) {
        packets.push([key, null]);
        continue;
      }
      try {
        if (!(await attach(resource, key))) complete = false;
      } catch {
        check();
        complete = false;
      }
    }
  }
  await flush(false);
  check();
  await commitArchive(base, sequence, packets, complete, signal);
  return complete;
}
