import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  type AssetResource,
  type ScopedThreadRef,
} from "@t3tools/contracts";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { assetEnvironment } from "../../state/assets";
import { readEnvironmentScope, readPreparedConnection } from "../../state/session";
import { isPrivateItemSession } from "../links/itemSessionsStore";
import { titlecatErrorCode, uploadToTitlecat } from "../titlecat/titlecatAdmin";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { readPublications } from "./publicThreads";

const limit = 25 * 1024 * 1024;
const queued = new Map<string, () => Promise<void>>();
const active = new Set<string>();

function drain() {
  while (active.size < 2 && queued.size) {
    const next = queued.entries().next().value;
    if (!next) return;
    const [key, run] = next;
    queued.delete(key);
    active.add(key);
    void run().finally(() => {
      active.delete(key);
      drain();
    });
  }
}

export async function openThreadAsset(
  { environmentId }: ScopedThreadRef,
  resource: AssetResource,
  signal: AbortSignal,
  maxBytes = limit,
) {
  const connection = readPreparedConnection(environmentId);
  if (!connection) return;
  const minted = await executeAtomQuery(
    appAtomRegistry,
    assetEnvironment.createUrl({ environmentId, input: { resource } }),
    { label: "Panther thread visual", reportFailure: false, refresh: true, signal },
  );
  if (
    minted._tag !== "Success" ||
    readPreparedConnection(environmentId)?.httpBaseUrl !== connection.httpBaseUrl
  )
    return;
  const url = resolveAssetUrl(connection.httpBaseUrl, minted.value.relativeUrl);
  if (!url) return;
  const response = await fetch(url, {
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    signal,
  });
  if (response.status !== 200 || Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    return;
  }
  const mimeType = response.headers.get("content-type") ?? "";
  if (
    (resource._tag === "attachment" &&
      resource.mimeType === "text/html" &&
      resource.disposition === "inline" &&
      !mimeType.startsWith("text/html")) ||
    ((resource._tag === "media-file" || resource._tag === "tool-output-image") &&
      !mimeType.startsWith("image/"))
  ) {
    await response.body?.cancel();
    return;
  }
  return response;
}

async function sourceBytes(ref: ScopedThreadRef, resource: AssetResource, signal: AbortSignal) {
  const blob = await (await openThreadAsset(ref, resource, signal))?.blob();
  if (blob?.size && blob.size <= limit) return blob;
}

// A pending visual never delays the transcript or another thread. Missing bytes are also
// advertised in the owner's next index, so a restart or a lost response is recoverable.
export function publishVisuals(
  ref: ScopedThreadRef,
  id: string,
  resources: ReadonlyMap<string, AssetResource> | undefined,
  missing: readonly string[] | undefined,
  signal: AbortSignal,
) {
  if (!resources || !missing?.length) return;
  const epoch = titlecatSessionEpoch();
  const valid = () =>
    !signal.aborted &&
    titlecatSessionEpoch() === epoch &&
    readPublications().get(scopedThreadKey(ref))?.id === id &&
    !isPrivateItemSession(ref) &&
    readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope);
  for (const output of missing) {
    const resource = resources.get(output);
    if (!resource) continue;
    const key = id + "/" + output;
    const allowed = () =>
      valid() &&
      (resource._tag === "attachment" ||
        (resource._tag === "media-file" &&
          readEnvironmentScope(ref.environmentId, AuthFilesystemReadScope)));
    function schedule(attempt: number) {
      if (!resource || queued.has(key) || active.has(key) || !allowed()) return;
      queued.set(key, async () => {
        if (!allowed()) return;
        try {
          const deadline = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
          const body = await sourceBytes(ref, resource, deadline);
          if (!allowed()) return;
          if (!body) throw new Error("Missing visual");
          await uploadToTitlecat("/api/sessions/upload-output", {
            query: { id, output },
            body,
            signal: deadline,
          });
        } catch (error) {
          const delay = [3_000, 20_000, 90_000][attempt];
          if (delay && allowed() && titlecatErrorCode(error) !== "unavailable")
            setTimeout(() => schedule(attempt + 1), delay);
        }
      });
      drain();
    }
    schedule(0);
  }
}
