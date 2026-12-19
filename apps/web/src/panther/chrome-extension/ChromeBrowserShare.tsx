import { useAtomValue } from "@effect/atom-react";
import { MonitorUpIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { Button } from "../../components/ui/button";
import { environmentCatalog } from "../../connection/catalog";
import { useThreadRouteRef } from "../../hooks/useThreadRouteTarget";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useRelayEnvironmentDiscovery } from "../../state/environments";
import pantherMark from "../panther-mark-64.png";
import { resolvePantherConnectUrl } from "../titlecat/connectConfig";
import { ChromeTitlecatSignIn } from "./ChromeTitlecatSignIn";
import { titlecatManagedEndpointOrigin } from "./managedConnectorAuth";
import { chromeSidePanel } from "./runtime";
import { chromeWorkSites } from "./webItems";

const connectionPrefix = "pantherChromeConnection:";
const pausedKey = "pantherChromeConnectionPaused";
const workSiteSetupKey = "pantherWorkSiteSetupHandled";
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

function ChromeConnectionAccess() {
  const { environments } = useRelayEnvironmentDiscovery();
  const relay = resolvePantherConnectUrl();
  const origins = new Set(
    Array.from(environments.values()).flatMap(({ environment: { endpoint } }) => {
      if (!relay || endpoint.providerKind !== "cloudflare_tunnel") return [];
      const origin = titlecatManagedEndpointOrigin(endpoint, relay);
      return origin ? [origin + "/*"] : [];
    }),
  );
  const originKey = [...origins].sort().join(" ");
  const [missing, setMissing] = useState<readonly string[]>([]);
  const [requesting, setRequesting] = useState(false);
  const [failed, setFailed] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observe Chrome grants for verified tunnel hosts after discovery
  useEffect(() => {
    const permissions = chromeSidePanel()?.permissions;
    if (!permissions?.contains) return;
    let active = true;
    const update = () => {
      void Promise.all(
        (originKey ? originKey.split(" ") : []).map(async (origin) =>
          (await permissions.contains?.({ origins: [origin] })) ? [] : [origin],
        ),
      ).then(
        (results) => {
          if (active) setMissing(results.flat());
        },
        () => {
          if (active) setMissing([]);
        },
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
  }, [originKey]);

  const current = missing.filter((origin) => origins.has(origin));
  if (!current.length) return null;
  return (
    <Button
      size="xs"
      variant="ghost"
      disabled={requesting}
      onClick={async () => {
        setRequesting(true);
        try {
          setFailed(!(await chromeSidePanel()?.permissions.request({ origins: current })));
        } catch {
          setFailed(true);
        }
        setRequesting(false);
      }}
    >
      {failed ? "Retry browser connection" : "Allow browser connection"}
    </Button>
  );
}

function ChromeConnectionStatus({ siteAccess }: { readonly siteAccess: ReactNode }) {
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

  const hasEnvironment =
    values !== null && Array.from(catalog.entries.values()).some((entry) => entry.enabled);
  const connected = thread
    ? values?.[connectionPrefix + thread.environmentId] === true
    : Object.entries(values ?? {}).some(
        ([key, value]) => key.startsWith(connectionPrefix) && value === true,
      );
  const label =
    values?.[pausedKey] === true
      ? "Chrome paused · Reopen the sidebar to reconnect"
      : connected
        ? "Chrome connected"
        : "Chrome disconnected";

  return (
    <div className="flex shrink-0 items-center justify-between gap-2 px-3 empty:hidden [&:not(:empty)]:border-t [&:not(:empty)]:py-1.5">
      {hasEnvironment ? (
        <div
          role="status"
          className="flex min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground"
        >
          <MonitorUpIcon className="size-4 shrink-0" aria-hidden />
          <span className="truncate">{label}</span>
        </div>
      ) : null}
      <ChromeConnectionAccess />
      {siteAccess}
      {hasEnvironment ? <ChromeTitlecatSignIn variant="ghost" /> : null}
    </div>
  );
}

export function ChromeSidePanelLayout({ children }: { readonly children: ReactNode }) {
  const [setup, setSetup] = useState<"loading" | "required" | "handled">(() =>
    chromeSidePanel()?.permissions.contains ? "loading" : "handled",
  );
  const [needsAccess, setNeedsAccess] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [failed, setFailed] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observe setup and optional permissions owned by this Chrome profile
  useEffect(() => {
    const chrome = chromeSidePanel();
    if (!chrome?.permissions.contains) return;
    const permissions = chrome.permissions;
    let active = true;
    const update = () => {
      void Promise.all([
        permissions.contains?.({ origins: chromeWorkSites }),
        chrome.storage.local?.get(workSiteSetupKey),
      ]).then(
        ([workSitesAllowed, saved]) => {
          if (!active) return;
          setNeedsAccess(!workSitesAllowed);
          setSetup((previous) =>
            previous === "handled" || workSitesAllowed || saved?.[workSiteSetupKey] === true
              ? "handled"
              : "required",
          );
        },
        () => {
          if (!active) return;
          setSetup("handled");
          setNeedsAccess(true);
        },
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

  const completeSetup = () => {
    setSetup("handled");
    setFailed(false);
    void chromeSidePanel()
      ?.storage.local?.set({ [workSiteSetupKey]: true })
      .catch(() => undefined);
  };

  const enable = async () => {
    setRequesting(true);
    setFailed(false);
    try {
      const allowed = await chromeSidePanel()?.permissions.request({
        origins: chromeWorkSites,
      });
      setNeedsAccess(!allowed);
      setFailed(!allowed);
      if (allowed && setup === "required") completeSetup();
    } catch {
      setFailed(true);
    }
    setRequesting(false);
  };

  if (setup === "loading") return null;
  if (setup === "required") {
    return (
      <main className="flex min-h-dvh items-center justify-center px-6 py-10 text-center">
        <div className="w-full max-w-sm">
          <img alt="" src={pantherMark} className="mx-auto mb-5 size-12 rounded-xl" />
          <h1 className="text-xl font-semibold tracking-tight">Enable Panther on work sites</h1>
          <p className="mt-2 text-pretty text-sm text-muted-foreground">
            Add items to Panther and see linked threads in TitleCat, Gmail, Slack, Calendar,
            Granola, and Sentry.
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <Button disabled={requesting} onClick={() => void enable()}>
              {failed ? "Try again" : "Allow site access"}
            </Button>
            <Button variant="ghost-muted" disabled={requesting} onClick={completeSetup}>
              Skip for now
            </Button>
          </div>
          {failed ? (
            <p role="alert" className="mt-2 text-sm text-muted-foreground">
              Allow access in Chrome to show Panther controls on these sites.
            </p>
          ) : null}
        </div>
      </main>
    );
  }
  const siteAccess = needsAccess ? (
    <Button size="xs" variant="ghost" disabled={requesting} onClick={() => void enable()}>
      {failed ? "Retry site access" : "Enable work sites"}
    </Button>
  ) : null;
  return (
    <div className="flex h-dvh flex-col">
      <div className="relative min-h-0 flex-1 max-md:[&_[data-slot=sidebar-wrapper]]:[--workspace-titlebar-content-left:calc(var(--workspace-controls-left)_+_2*var(--workspace-titlebar-control-size)_+_var(--workspace-titlebar-control-gap))]! [&_[data-slot=sidebar-wrapper]]:relative [&_[data-slot=sidebar-wrapper]]:h-full! [&_[data-slot=sidebar-wrapper]]:min-h-0! [&_[data-slot=sidebar-inset]]:h-full! [&_[data-slot=sidebar-container]]:absolute! [&_[data-slot=sidebar-container]]:h-full!">
        {children}
      </div>
      <ChromeConnectionStatus siteAccess={siteAccess} />
    </div>
  );
}
