import { useAtomValue } from "@effect/atom-react";
import { MonitorUpIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { Button } from "../../components/ui/button";
import { environmentCatalog } from "../../connection/catalog";
import { useThreadRouteRef } from "../../hooks/useThreadRouteTarget";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { ChromeTitlecatSignIn } from "./ChromeTitlecatSignIn";
import { chromeSidePanel } from "./runtime";
import { chromeWorkSites } from "./webItems";

const connectionPrefix = "pantherChromeConnection:";
const pausedKey = "pantherChromeConnectionPaused";
const isStatusKey = (key: string) => key.startsWith(connectionPrefix) || key === pausedKey;

export function startChromeBrowserConnection() {
  const chrome = chromeSidePanel();
  if (!chrome) return;
  void chrome.runtime.sendMessage({ type: "pantherChromeResume" }).catch(() => undefined);
  appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, (catalog) => {
    if (catalog.isReady) {
      void chrome.runtime
        .sendMessage({ type: "pantherChromeCatalogChanged" })
        .catch(() => undefined);
    }
  });
}

function ChromeConnectionStatus() {
  const thread = useThreadRouteRef();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const [values, setValues] = useState<Readonly<Record<string, unknown>> | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observe connection state owned by the extension worker
  useEffect(() => {
    const chrome = chromeSidePanel();
    if (!chrome) return;
    const storage = chrome.storage.session;
    let active = true;
    const updates = new Map<string, unknown>();
    const onChanged: Parameters<typeof storage.onChanged.addListener>[0] = (changes) => {
      const entries = Object.entries(changes).filter(([key]) => isStatusKey(key));
      if (entries.length === 0) return;
      for (const [key, change] of entries) updates.set(key, change.newValue);
      setValues((previous) => ({ ...previous, ...Object.fromEntries(updates) }));
    };
    storage.onChanged.addListener(onChanged);
    void storage.get(null).then(
      (items) => {
        if (active) {
          setValues({
            ...Object.fromEntries(Object.entries(items).filter(([key]) => isStatusKey(key))),
            ...Object.fromEntries(updates),
          });
        }
      },
      () => undefined,
    );
    return () => {
      active = false;
      storage.onChanged.removeListener(onChanged);
    };
  }, []);

  if (!values || !Array.from(catalog.entries.values()).some((entry) => entry.enabled)) return null;
  const connected = thread
    ? values[connectionPrefix + thread.environmentId] === true
    : Object.entries(values).some(
        ([key, value]) => key.startsWith(connectionPrefix) && value === true,
      );
  const label =
    values[pausedKey] === true
      ? "Chrome paused · Reopen the sidebar to reconnect"
      : connected
        ? "Chrome connected"
        : "Chrome disconnected";

  return (
    <div className="flex shrink-0 items-center justify-between gap-2 border-t px-3 py-1.5">
      <div
        role="status"
        className="flex min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground"
      >
        <MonitorUpIcon className="size-4 shrink-0" aria-hidden />
        <span className="truncate">{label}</span>
      </div>
      <ChromeWorkSiteAccess />
      <ChromeTitlecatSignIn variant="ghost" />
    </div>
  );
}

function ChromeWorkSiteAccess() {
  const [needsAccess, setNeedsAccess] = useState(false);
  const [failed, setFailed] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the permission action in sync with Chrome settings
  useEffect(() => {
    const permissions = chromeSidePanel()?.permissions;
    if (!permissions) return;
    let active = true;
    const update = () => {
      void permissions.contains?.({ origins: chromeWorkSites }).then(
        (allowed) => {
          if (active) setNeedsAccess(!allowed);
        },
        () => undefined,
      );
    };
    update();
    permissions.onAdded?.addListener(update);
    permissions.onRemoved?.addListener(update);
    return () => {
      active = false;
      permissions.onAdded?.removeListener(update);
      permissions.onRemoved?.removeListener(update);
    };
  }, []);
  if (!needsAccess) return null;
  return (
    <Button
      size="xs"
      variant="ghost"
      onClick={() =>
        void chromeSidePanel()
          ?.permissions.request({ origins: chromeWorkSites })
          .then(
            (allowed) => {
              setNeedsAccess(!allowed);
              setFailed(!allowed);
            },
            () => setFailed(true),
          )
      }
    >
      {failed ? "Retry site access" : "Enable work sites"}
    </Button>
  );
}

export function ChromeSidePanelLayout({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex h-dvh flex-col">
      <div className="relative min-h-0 flex-1 max-md:[&_[data-slot=sidebar-wrapper]]:[--workspace-titlebar-content-left:calc(var(--workspace-controls-left)_+_2*var(--workspace-titlebar-control-size)_+_var(--workspace-titlebar-control-gap))]! [&_[data-slot=sidebar-wrapper]]:relative [&_[data-slot=sidebar-wrapper]]:h-full! [&_[data-slot=sidebar-wrapper]]:min-h-0! [&_[data-slot=sidebar-inset]]:h-full! [&_[data-slot=sidebar-container]]:absolute! [&_[data-slot=sidebar-container]]:h-full!">
        {children}
      </div>
      <ChromeConnectionStatus />
    </div>
  );
}
