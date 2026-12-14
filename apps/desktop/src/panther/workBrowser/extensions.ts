// oxlint-disable effecttsgo/node-builtin-import -- Electron loads unpacked extensions and launches macOS native messaging hosts by absolute path.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { WorkBrowserState, WorkExtensionName } from "@t3tools/contracts";
import * as Electron from "electron";
import { installStorePackage, packageDigest, isStoreBuildChanged } from "./storePackage.ts";
import { packages } from "./packages.ts";

export function extensionRoot() {
  return NodePath.join(Electron.app.getPath("userData"), "work-browser-extensions");
}

export type WorkExtension = WorkBrowserState["extensions"][number];
export type NativeHost = (typeof packages)["1Password" | "Granola"]["native"];

export function verifiedHost(host: NativeHost) {
  return new Promise<boolean>((resolve) => {
    const requirement =
      'anchor apple generic and certificate leaf[subject.OU] = "' +
      host.team +
      '" and identifier "' +
      host.identifier +
      '"';
    NodeChildProcess.execFile(
      "/usr/bin/codesign",
      ["--verify", "--strict", "-R=" + requirement, host.path],
      { env: {}, timeout: 5000 },
      (error) => resolve(!error),
    );
  });
}

const verifying = new Map<string, Promise<boolean>>();
const exists = (file: string) =>
  NodeFSP.lstat(file).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );

async function stageFromChrome(name: WorkExtensionName, candidate: string) {
  const pkg = packages[name];
  const chrome = NodePath.join(Electron.app.getPath("appData"), "Google", "Chrome");
  for (const profile of await NodeFSP.readdir(chrome).catch(() => [])) {
    if (!/^(Default|Profile \d+)$/.test(profile)) continue;
    const root = NodePath.join(chrome, profile, "Extensions", pkg.id);
    for (const version of await NodeFSP.readdir(root).catch(() => [])) {
      if (version.replace(/_\d+$/, "") !== pkg.version) continue;
      const source = NodePath.join(root, version);
      if ((await packageDigest(source, true).catch(() => null)) !== pkg.sha256) continue;
      await NodeFSP.cp(source, candidate, {
        recursive: true,
        filter: (file) => file !== NodePath.join(source, "_metadata"),
      });
      return (await packageDigest(candidate)) === pkg.sha256;
    }
  }
  return false;
}

// Meet and every login share immutable program files, never partition data.
// Stage and verify completely before touching an existing copy.
async function ensurePackage(directory: string, name: WorkExtensionName, bundled: boolean) {
  const pkg = packages[name];
  const digest = await packageDigest(directory).catch(() => null);
  if (bundled) return digest === packages.TitleCat.bundled;
  if (digest === pkg.sha256) return true;
  if (!("store" in pkg)) return false;
  if (digest === pkg.store.unpacked) return true;
  await NodeFSP.mkdir(NodePath.dirname(directory), { recursive: true, mode: 0o700 });
  const staging = await NodeFSP.mkdtemp(directory + "-");
  const previous = NodePath.join(staging, "previous");
  let keepPrevious = false;
  try {
    let candidate = NodePath.join(staging, "chrome");
    if (!(await stageFromChrome(name, candidate).catch(() => false))) {
      candidate = NodePath.join(staging, "download");
      await installStorePackage(pkg.id, pkg.store, candidate);
    }
    if (await exists(directory)) {
      await NodeFSP.rename(directory, previous);
      keepPrevious = true;
    }
    try {
      await NodeFSP.rename(candidate, directory);
      keepPrevious = false;
    } catch (error) {
      if (keepPrevious) {
        await NodeFSP.rename(previous, directory);
        keepPrevious = false;
      }
      throw error;
    }
    return true;
  } finally {
    if (!keepPrevious) await NodeFSP.rm(staging, { recursive: true, force: true });
  }
}

function verifiedPackage(directory: string, name: WorkExtensionName, bundled: boolean) {
  const current = verifying.get(directory);
  if (current) return current;
  const pending = ensurePackage(directory, name, bundled).finally(() =>
    verifying.delete(directory),
  );
  verifying.set(directory, pending);
  return pending;
}

export async function loadPackage(
  session: Electron.Session,
  root: string,
  name: WorkExtensionName,
): Promise<WorkExtension> {
  const pkg = packages[name];
  const bundled = name === "TitleCat" && Electron.app.isPackaged;
  const directory = bundled
    ? NodePath.join(process.resourcesPath, "panther-titlecat")
    : NodePath.join(root, pkg.id + "-" + pkg.version);
  const failure = { name, version: null };
  try {
    if (!(await verifiedPackage(directory, name, bundled)))
      return { ...failure, status: "unverified" };
    const icon = await NodeFSP.readFile(NodePath.join(directory, pkg.icon));
    const ext = await session.extensions.loadExtension(directory);
    if (ext.id !== pkg.id || ext.version !== pkg.version) {
      session.extensions.removeExtension(ext.id);
      return { ...failure, status: "unverified" };
    }
    return {
      name,
      version: pkg.version,
      status: "ready",
      icon: "data:image/png;base64," + icon.toString("base64"),
    };
  } catch (error) {
    if (isStoreBuildChanged(error)) return { ...failure, status: "store-changed" };
    return {
      ...failure,
      status:
        typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"
          ? "missing"
          : "failed",
    };
  }
}
