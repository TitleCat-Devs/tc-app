import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type { AssetResource, ScopedThreadRef } from "@t3tools/contracts";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { assetEnvironment } from "../../state/assets";
import { readPreparedConnection } from "../../state/session";

export async function openThreadAsset(
  { environmentId }: ScopedThreadRef,
  resource: AssetResource,
  signal: AbortSignal,
  maxBytes: number,
) {
  const connection = readPreparedConnection(environmentId);
  if (!connection) return;
  const query = assetEnvironment.createUrl({ environmentId, input: { resource } });
  const minted = await executeAtomQuery(appAtomRegistry, query, {
    label: "Panther thread visual",
    reportFailure: false,
    refresh: appAtomRegistry.getNodes().has(query),
    signal,
  });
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
