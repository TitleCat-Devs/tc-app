// oxlint-disable effecttsgo/node-builtin-import -- Chrome reads these files directly, outside Electron's ASAR filesystem.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import type { PantherChromeExtensionState } from "@t3tools/contracts";
import { FORK_CHROME_EXTENSION_PUBLIC_KEY } from "@t3tools/shared/forkBrand";
import {
  chromeExtensionArchive,
  chromeExtensionFeed,
  chromeUpdateMarker,
  compareChromeVersions,
  isChromeVersion,
  maxChromeArchiveBytes,
} from "@t3tools/shared/panther/chromeExtension";

const run = NodeUtil.promisify(NodeChildProcess.execFile);
const pending = new Map<string, Promise<PantherChromeExtensionState>>();

async function manifestVersion(directory: string) {
  const file = NodePath.join(directory, "manifest.json");
  try {
    const info = await NodeFSP.lstat(file);
    if (!info.isFile() || info.size > 64 * 1024) return null;
    const manifest: { version?: unknown; key?: unknown; manifest_version?: unknown } = JSON.parse(
      await NodeFSP.readFile(file, "utf8"),
    );
    return manifest.manifest_version === 3 &&
      manifest.key === FORK_CHROME_EXTENSION_PUBLIC_KEY &&
      isChromeVersion(manifest.version)
      ? manifest.version
      : null;
  } catch {
    return null;
  }
}

export async function readChromeExtension(root: string): Promise<PantherChromeExtensionState> {
  const directory = NodePath.join(root, "Panther for Chrome");
  const version = await manifestVersion(directory);
  return version ? { status: "ready", directory, version } : { status: "unprepared" };
}

async function downloadArchive(response: Response, file: string, expected: string) {
  if (!response.ok || !response.body) throw new Error("Chrome extension download failed.");
  const reader = response.body.getReader();
  const out = await NodeFSP.open(file, "wx", 0o600);
  const hash = NodeCrypto.createHash("sha256");
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxChromeArchiveBytes) throw new Error("Chrome extension archive is too large.");
      hash.update(value);
      await out.writeFile(value);
    }
    if (hash.digest("hex") !== expected)
      throw new Error("Chrome extension archive digest mismatch.");
  } finally {
    await out.close();
    await reader.cancel().catch(() => undefined);
  }
}

async function applyUpdate(root: string, prepare: boolean, request: typeof fetch) {
  const directory = NodePath.join(root, "Panther for Chrome");
  const previous = NodePath.join(root, "previous");
  const staging = NodePath.join(root, "staging");
  const remove = (file: string) => NodeFSP.rm(file, { recursive: true, force: true });
  if (!(await manifestVersion(directory)) && (await manifestVersion(previous))) {
    await remove(directory);
    await NodeFSP.rename(previous, directory);
  }
  await Promise.all([remove(previous), remove(staging)]);
  const installed = await readChromeExtension(root);
  if (!prepare && installed.status !== "ready") return installed;

  const options = { redirect: "error", signal: AbortSignal.timeout(90_000) } as const;
  try {
    const response = await request(`${chromeExtensionFeed}/latest.json`, options);
    if (!response.ok) throw new Error("Chrome extension update feed is unavailable.");
    const { version, sha256 }: { version?: unknown; sha256?: unknown } = await response.json();
    if (!isChromeVersion(version) || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) {
      throw new Error("Invalid Chrome extension release.");
    }
    if (installed.status === "ready" && compareChromeVersions(version, installed.version) <= 0) {
      return installed;
    }

    await NodeFSP.mkdir(staging, { recursive: true, mode: 0o700 });
    const archive = NodePath.join(staging, "package.zip");
    const unpacked = NodePath.join(staging, "extension");
    await downloadArchive(
      await request(`${chromeExtensionFeed}/${chromeExtensionArchive(version)}`, options),
      archive,
      sha256,
    );
    await NodeFSP.mkdir(unpacked, { mode: 0o700 });
    await run(
      "/usr/bin/tar",
      ["-xf", archive, "-C", unpacked, "--no-same-owner", "--no-same-permissions"],
      {
        timeout: 60_000,
      },
    );
    const files = await NodeFSP.readdir(unpacked, { recursive: true, withFileTypes: true });
    if (
      files.some((file) => !file.isFile() && !file.isDirectory()) ||
      (await manifestVersion(unpacked)) !== version ||
      !files.some((file) => file.name === "worker.js" && file.parentPath === unpacked)
    ) {
      throw new Error("Invalid unpacked Chrome extension.");
    }
    await NodeFSP.writeFile(
      NodePath.join(unpacked, chromeUpdateMarker),
      JSON.stringify({ version }),
    );

    if (installed.status === "ready") await NodeFSP.rename(directory, previous);
    else await remove(directory);
    try {
      await NodeFSP.rename(unpacked, directory);
    } catch (error) {
      if (installed.status === "ready") await NodeFSP.rename(previous, directory);
      throw error;
    }
    await remove(previous);
    return { status: "ready", directory, version } as const;
  } catch {
    return installed.status === "ready"
      ? await readChromeExtension(root)
      : ({ status: "unavailable" } as const);
  } finally {
    await remove(staging);
  }
}

export function updateChromeExtension(
  root: string,
  prepare: boolean,
  request = fetch,
): Promise<PantherChromeExtensionState> {
  const current = pending.get(root);
  if (current)
    return prepare ? current.then(() => updateChromeExtension(root, true, request)) : current;
  const update = applyUpdate(root, prepare, request).finally(() => pending.delete(root));
  pending.set(root, update);
  return update;
}
