import type { Session } from "electron";
import { bridgeNativeMessaging } from "./NativeMessaging.ts";
import { extensionRoot, loadPackage, verifiedHost } from "./workBrowser/extensions.ts";
import { extensionOrigin, packages } from "./workBrowser/packages.ts";

// Use the same signed helper and pinned code as Persistent browser. Meet has its
// own permission policy, session and service-worker preload.
export async function installGranolaCompanion(session: Session, serviceWorkerPreloadPath: string) {
  const { native } = packages.Granola;
  if (!(await verifiedHost(native))) return null;
  const origin = extensionOrigin("Granola");
  session.registerPreloadScript({
    type: "service-worker",
    filePath: serviceWorkerPreloadPath,
    matches: [origin + "*"],
  });
  let enabled = true;
  const disconnect = bridgeNativeMessaging(
    session,
    origin,
    native.host,
    native.path,
    () => enabled,
  );
  const loaded = await loadPackage(session, extensionRoot(), "Granola");
  if (loaded.status !== "ready") {
    enabled = false;
    disconnect();
  }
  return loaded.version;
}
