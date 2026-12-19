import type { ThreadId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { openTitlecatStream, requestTitlecat, uploadToTitlecat } from "../titlecat/titlecatAdmin";

const endpoint = "/api/sessions/thread-archive";

export function readArchivePacket(
  id: string,
  version: number,
  op: "stream" | "history" | "item" | "command" | "attachment",
  target: string,
  signal: AbortSignal,
  subagents: readonly ThreadId[],
) {
  const deadline = AbortSignal.any([
    signal,
    AbortSignal.timeout(op === "attachment" ? 1_800_000 : 60_000),
  ]);
  return openTitlecatStream(`${endpoint}/read`, deadline, {
    id,
    version,
    op,
    target,
    ...(subagents.length && { subagents }),
  });
}

export type ArchiveBase = { id: string; version: number };
export type ArchivePacket = readonly [key: string, chunks: readonly string[] | null];

const hashes = Schema.Array(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))).check(
  Schema.isMaxLength(256),
);
const decodeMissing = Schema.decodeUnknownSync(
  Schema.Struct({ missing: hashes, available: hashes }),
);
const decodeReceipt = Schema.decodeUnknownSync(
  Schema.Struct({
    ok: Schema.Literal(true),
    archiveVersion: Schema.Int,
  }),
);

export async function compareArchive(
  base: ArchiveBase,
  keys: { hashes: string[] } | { assets: string[] },
  signal: AbortSignal,
) {
  return decodeMissing(
    await requestTitlecat<unknown>(endpoint + "/prepare", {
      method: "POST",
      body: { ...base, ...keys },
      read: true,
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    }),
  );
}

// Frame the missing chunks in one request. A transcript can have hundreds of small tool details.
export async function stageArchive(
  base: ArchiveBase,
  chunks: readonly Uint8Array<ArrayBuffer>[],
  text: boolean,
  signal: AbortSignal,
) {
  const parts: BlobPart[] = [];
  for (const chunk of chunks) {
    const header = new DataView(new ArrayBuffer(4));
    header.setUint32(0, chunk.byteLength);
    parts.push(header, chunk);
  }
  let body = new Blob(parts);
  let gzip = "0";
  if (text && body.size > 1024 && typeof CompressionStream !== "undefined") {
    const compressed = await new Response(
      body.stream().pipeThrough(new CompressionStream("gzip")),
    ).blob();
    if (compressed.size < body.size) {
      body = compressed;
      gzip = "1";
    }
  }
  signal.throwIfAborted();
  await uploadToTitlecat(endpoint + "/stage", {
    query: { id: base.id, version: String(base.version), gzip },
    signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
    body,
  });
}

export async function commitArchive(
  base: ArchiveBase,
  sequence: number,
  packets: readonly ArchivePacket[],
  complete: boolean,
  signal: AbortSignal,
) {
  return decodeReceipt(
    await requestTitlecat<unknown>(endpoint + "/commit", {
      method: "POST",
      body: { ...base, sequence, packets, complete },
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    }),
  );
}
