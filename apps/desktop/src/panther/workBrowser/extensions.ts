// oxlint-disable effecttsgo/node-builtin-import -- Electron loads unpacked extensions and launches macOS native messaging hosts by absolute path.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { WorkBrowserState, WorkExtensionName } from "@t3tools/contracts";
import * as Electron from "electron";
import { installStorePackage, packageDigest } from "./storePackage.ts";

export const packages = {
  "1Password": {
    id: "aeblfdkhhhdcdjpifhhbdiojplfjncoa",
    version: "8.12.48.25",
    sha256: "b73bddac5b17d5e481be7d390001392f19c81b9ea74b07621ddd56fe1e7f1b28",
    store: {
      crx: "d4100ee3b68a85f0a8b31a90943c41e9ea76a073929c7bd4a466460242a96e65",
      unpacked: "e07d556e947efed89f714a3c51c17e1b7eec1cf1454a6bf8a16b91b12d05b850",
      // Chrome adds this public CRX signing key to the installed manifest to retain the extension ID.
      manifestKey:
        "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAnHpaUll4uWujpAdbIXOQY2WE6hk8PllsYsnoUaj5qHXwv4IB6A9pONqGaTL2KL20u6E6XVhncY6Ae6SQSBQqiIkgjPsiG0NDNsDlju/kzBnfimKFC/bpzOrqFqbhswQHifnet5uHlpG97whTzLO3ka0M5aqB9V9mD/0qVXvNgAVVnSTULH254YqpeCcAhmsKiFZSL6OrOZmCp8kZ/OeOUK9iYWYylL7VcOXVrZf10EPrlaCNXzVk7K35dPuQ7svhA0Pgju3kngB4RLa5Iojhw3IT+B5+m8pisjOSd1oKMrRmhGs7rDhF5IEtAiVxqVp7uOOMPQj3vrbMDAzf7vqLtQIDAQAB",
    },
    popup: "popup/index.html",
    icon: "images/icons/onepassword-48.png",
    native: {
      host: "com.1password.1password",
      path: "/Applications/1Password.app/Contents/Library/LoginItems/1Password Browser Helper.app/Contents/MacOS/1Password-BrowserSupport",
      team: "2BUA8C4S2C",
      identifier: "com.1password.browser-support",
    },
  },
  TitleCat: {
    id: "bfckkngfioljnkbgfmoakedafldkfikl",
    version: "1.6.3",
    sha256: "f090bc453858bec5c38485ec61a337342cb83ec7539da865205c27e6df899622",
    bundled: "9c6ea8199f27e33bb9e75463667df76486dade2352ee2115f50122b16e58aa50",
    popup: "popup.html",
    icon: "icon-32.png",
  },
  Webshare: {
    id: "bdokeillmfmaogjpficejjcjekcflkdh",
    version: "1.0.26",
    sha256: "f341c0ecf06f498f36986def3f7816a9469fdbbcd7e61b5eabaf21005f733c49",
    store: {
      crx: "e3b6fabfdb96e17dabd27adc316656a175914d688bd4796a9c4bdb6fbd27a657",
      unpacked: "6354dd58d0d3a6b3958c9f8e20355628bb2f938ce9da931d7172b3cce5a6cd72",
    },
    popup: "popup.html",
    icon: "icon/default_32.png",
  },
  Granola: {
    id: "opaadbjlebbbnmjjgdmdllingedoleml",
    version: "0.4.19",
    sha256: "3f35a8e7bf690ee0f1568758e5ed917412b7ef55dc7b1c63ceea95b195239968",
    store: {
      crx: "68cbcec823ea24e10c5bb0b358989c05957b08dcc8e545c0261bcc8bf460caa1",
      unpacked: "c300807d6b0c0eb666ac1782e81f3451b26301441fc47a8d8994b11e40564968",
    },
    popup: "popup.html",
    icon: "icon/32.png",
    native: {
      host: "com.granola.app",
      path: "/Applications/Granola.app/Contents/Resources/native-host/chrome-extension-host",
      team: "QZ7DHHLN25",
      identifier: "chrome-extension-host",
    },
  },
} as const;
export const extensionNames = Object.keys(packages) as WorkExtensionName[];
export const extensionOrigin = (name: WorkExtensionName) =>
  "chrome-extension://" + packages[name].id + "/";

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

// Chrome replaces installed versions on update. Keep a verified copy of the
// program files so future launches don't depend on the source profile.
async function stageFromChrome(name: WorkExtensionName, directory: string) {
  const chrome = NodePath.join(Electron.app.getPath("appData"), "Google", "Chrome");
  const pkg = packages[name];
  for (const profile of await NodeFSP.readdir(chrome).catch(() => [])) {
    if (!/^(Default|Profile \d+)$/.test(profile)) continue;
    const root = NodePath.join(chrome, profile, "Extensions", pkg.id);
    for (const version of await NodeFSP.readdir(root).catch(() => [])) {
      if (version.replace(/_\d+$/, "") !== pkg.version) continue;
      const source = NodePath.join(root, version);
      if ((await packageDigest(source, true).catch(() => null)) !== pkg.sha256) continue;
      await NodeFSP.mkdir(NodePath.dirname(directory), { recursive: true, mode: 0o700 });
      const staged = await NodeFSP.mkdtemp(directory + "-");
      try {
        await NodeFSP.cp(source, staged, {
          recursive: true,
          filter: (file) => file !== NodePath.join(source, "_metadata"),
        });
        await NodeFSP.rename(staged, directory);
      } finally {
        await NodeFSP.rm(staged, { recursive: true, force: true });
      }
      return;
    }
  }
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
    if ("store" in pkg && !(await NodeFSP.lstat(directory).catch(() => null))) {
      await stageFromChrome(name, directory).catch(() => {});
      if (!(await NodeFSP.lstat(directory).catch(() => null))) {
        await installStorePackage(pkg.id, pkg.store, directory);
      }
    }
    const digest = await packageDigest(directory);
    const approved = bundled
      ? digest === packages.TitleCat.bundled
      : digest === pkg.sha256 || ("store" in pkg && digest === pkg.store.unpacked);
    if (!approved) return { ...failure, status: "unverified" };
    const ext = await session.extensions.loadExtension(directory);
    if (ext.id !== pkg.id || ext.version !== pkg.version) {
      session.extensions.removeExtension(ext.id);
      return { ...failure, status: "unverified" };
    }
    const icon = await NodeFSP.readFile(NodePath.join(directory, pkg.icon));
    return {
      name,
      version: pkg.version,
      status: "ready",
      icon: "data:image/png;base64," + icon.toString("base64"),
    };
  } catch (error) {
    return {
      ...failure,
      status:
        typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"
          ? "missing"
          : "failed",
    };
  }
}
