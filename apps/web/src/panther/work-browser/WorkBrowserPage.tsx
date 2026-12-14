import type { WorkBrowserBridge, WorkBrowserState, WorkBrowserAction } from "@t3tools/contracts";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChevronRightIcon,
  GlobeLockIcon,
  PlusIcon,
  PuzzleIcon,
  RotateCwIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import { useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { FORK_APP_NAME } from "@t3tools/shared/forkBrand";
import { registerCommands } from "../../shortcuts/dispatcher";
import { resolveAddressBarInput, resolveSearchUrlTemplate } from "@t3tools/shared/preview";
import { getClientSettings } from "../../hooks/useSettings";
import { isFileAddress } from "../browser/useOpenFileAddress";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { workspaceBrowserRef } from "../panel/workspaceBrowser";
import { titlecatSiteUrl } from "../records/recordLinks";
import { TitlecatRecordAction } from "../titlecat-site/TitlecatRecordAction";
import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";
import { titlecatSessionId } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { useWorkBrowser } from "./useWorkBrowser";

type Extension = WorkBrowserState["extensions"][number];
const descriptions = {
  "1Password": "Fill logins and use passkeys saved in 1Password.",
  TitleCat: "Work with Qualia and Settlor orders.",
  Granola: "Connect Google Meet to Granola on this Mac.",
  Webshare: "Use a proxy for these browser tabs on this Mac.",
};
const proxyStatus = {
  off: "Proxy off",
  connecting: "Changing proxy…",
  on: "Proxy on",
  error: "Proxy failed",
  blocked: "Webshare needs attention",
};
const statusLabels = {
  ready: "Loaded",
  loading: "Loading…",
  missing: "Package missing",
  unverified: "Package changed",
  "store-changed": "Update required",
  failed: "Couldn’t load",
};

function ExtensionIcon({ extension, small = false }: { extension: Extension; small?: boolean }) {
  const size = small ? "size-4" : "size-7";
  return extension.icon ? (
    <img src={extension.icon} className={cn(size, "shrink-0 object-contain")} alt="" />
  ) : (
    <PuzzleIcon className={cn(size, "shrink-0 text-muted-foreground")} />
  );
}

function BrowserSettings({
  state,
  send,
}: {
  state: WorkBrowserState;
  send: (action: WorkBrowserAction) => void;
}) {
  return (
    <div className="absolute inset-0 overflow-auto scrollbar-gutter-both">
      <div className="mx-auto flex max-w-xl flex-col px-5 pt-8 @min-[540px]/browser:pt-16 pb-12 @min-[520px]/browser:px-8">
        <div className="mb-3 flex items-center gap-2 text-muted-foreground text-xs">
          <GlobeLockIcon className="size-4" />
          {FORK_APP_NAME}
        </div>
        <h1 className="font-semibold text-2xl tracking-tight">Browser settings</h1>
        <p className="mt-1.5 text-muted-foreground text-sm leading-5">
          These tabs stay on this Mac. Panther’s agent browser tools can’t see or control them.
        </p>
        <h2 className="mt-8 border-border/70 border-b pb-2 font-medium text-muted-foreground text-xs">
          Extensions
        </h2>
        {state.extensions.map((extension) => {
          const ready = extension.status === "ready";
          return (
            <div
              key={extension.name}
              className="flex items-center gap-3 border-border/60 border-b py-4"
            >
              <ExtensionIcon extension={extension} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <h3 className="font-medium text-sm">{extension.name}</h3>
                  <span className="text-muted-foreground text-xs">
                    {extension.version ?? statusLabels[extension.status]}
                  </span>
                </div>
                <p className="mt-0.5 text-pretty text-muted-foreground text-xs leading-4.5">
                  {extension.status === "store-changed"
                    ? "The Web Store now offers a different build. Check for a Panther update."
                    : (extension.status === "missing" || extension.status === "failed") &&
                        extension.name !== "TitleCat"
                      ? "Check your connection and try again. If this continues, check for a Panther update."
                      : descriptions[extension.name]}
                </p>
              </div>
              {extension.name === "1Password" && state.onePasswordReady === false && ready ? (
                <Button size="sm" onClick={() => send({ type: "setup" })}>
                  Set up
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={extension.status === "loading"}
                  onClick={() =>
                    send({ type: ready ? "extension" : "retryExtension", name: extension.name })
                  }
                >
                  {ready ? "Open" : "Retry"}
                </Button>
              )}
            </div>
          );
        })}
        <div className="mt-6">
          <Button size="sm" variant="outline" onClick={() => send({ type: "clear" })}>
            Clear Persistent browser data…
          </Button>
        </div>
      </div>
    </div>
  );
}

function Browser({
  bridge,
  login,
  setup,
}: {
  bridge: WorkBrowserBridge;
  login: string | null;
  setup: boolean;
}) {
  const panel = usePantherPanelHost();
  const tabs = useRef<HTMLDivElement>(null);
  const [addressError, setAddressError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const {
    state,
    input,
    focus,
    viewport,
    rowAction,
    send,
    failed,
    resumeSetup,
    settings,
    setSettings,
  } = useWorkBrowser(bridge, login, setup);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the current native tab visible in a narrow pane
  useLayoutEffect(() => {
    if (state?.active == null) return;
    tabs.current
      ?.querySelector('[data-browser-tab="' + state.active + '"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [state?.active]);
  const act = (action: WorkBrowserAction) => {
    if (action.type !== "clear" && action.type !== "retryExtension") setSettings(false);
    setAddressError(null);
    setEditing(null);
    send(action);
  };
  const openTab = () => {
    act({ type: "new" });
    focus();
  };
  const root = useRef<HTMLDivElement>(null);
  const onShortcut = useEffectEvent(
    (event: KeyboardEvent, command: "new" | "close" | "reload" | "focus") => {
      if (!state || state.active === null) return false;
      event.preventDefault();
      if (event.repeat) return;
      if (command === "new") openTab();
      else if (command === "focus") focus();
      else if (command === "close") act({ type: "close", tab: state.active });
      else if (state.address) act({ type: "reload" });
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- match the native page shortcuts while the browser toolbar owns keyboard focus
  useLayoutEffect(() => {
    if (panel?.active === false) return;
    return registerCommands(
      {
        "rightPanel.new": (event) => onShortcut(event, "new"),
        "rightPanel.close": (event) => onShortcut(event, "close"),
        "preview.refresh": (event) => onShortcut(event, "reload"),
        "preview.focusUrl": (event) => onShortcut(event, "focus"),
      },
      {
        capture: true,
        context: () => ({ previewFocus: true, rightPanelOpen: true }),
        when: ({ target, key }) =>
          (target instanceof Node && !!root.current?.contains(target)) ||
          (target === document.body && key.toLowerCase() === "r"),
      },
    );
  }, [panel?.active]);
  const error = failed
    ? "Couldn’t reach Persistent browser. Close and reopen this tab."
    : (addressError ?? state?.error);
  return (
    <div
      ref={root}
      className="@container/browser flex min-h-0 min-w-0 flex-1 flex-col bg-background"
    >
      {state && (
        <div className="flex shrink-0 items-center gap-1 border-border/60 border-b bg-muted/25 px-2 py-1">
          <div
            role="group"
            aria-label="Browser tabs"
            ref={tabs}
            className="flex min-w-0 items-center gap-1 overflow-x-auto"
          >
            {state.tabs.map((tab) => (
              <div
                key={tab.id}
                data-browser-tab={tab.id}
                className={cn(
                  "flex w-44 min-w-24 items-center rounded-md px-1 text-xs",
                  tab.id === state.active
                    ? "bg-foreground/10"
                    : "text-muted-foreground hover:bg-foreground/5",
                )}
              >
                <button
                  type="button"
                  className="min-w-0 flex-1 cursor-pointer truncate px-1.5 py-1.5 text-left"
                  aria-pressed={tab.id === state.active}
                  onClick={() => act({ type: "select", tab: tab.id })}
                >
                  {tab.title}
                </button>
                <Button
                  variant="ghost"
                  size="icon-micro"
                  aria-label={"Close " + tab.title}
                  onClick={() => act({ type: "close", tab: tab.id })}
                >
                  <XIcon />
                </Button>
              </div>
            ))}
          </div>
          <Button
            size="icon-sm"
            variant="ghost-muted"
            title="New browser tab (⌘T)"
            aria-label="New browser tab"
            onClick={openTab}
          >
            <PlusIcon />
          </Button>
        </div>
      )}
      <div className="flex shrink-0 items-center gap-0.5 border-border/65 border-b px-1.5 py-1.5 @min-[520px]/browser:gap-1">
        <Button
          size="icon-sm"
          variant="ghost-muted"
          disabled={!settings && !state?.back}
          title="Back"
          aria-label="Back"
          onClick={() => (settings ? setSettings(false) : act({ type: "back" }))}
        >
          <ArrowLeftIcon />
        </Button>
        <div className="hidden @min-[420px]/browser:contents">
          <Button
            size="icon-sm"
            variant="ghost-muted"
            disabled={!state?.forward}
            title="Forward"
            aria-label="Forward"
            onClick={() => act({ type: "forward" })}
          >
            <ArrowRightIcon />
          </Button>
        </div>
        <Button
          size="icon-sm"
          variant="ghost-muted"
          disabled={!state?.address}
          title="Reload"
          aria-label="Reload"
          onClick={() => act({ type: "reload" })}
        >
          {state?.loading ? <Spinner /> : <RotateCwIcon />}
        </Button>
        <form
          className="mx-1 flex min-w-0 flex-1 items-center gap-2 rounded-md border border-input bg-muted/25 px-2 focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring"
          onSubmit={(event) => {
            event.preventDefault();
            const raw = input.current?.value.trim();
            if (!raw) return;
            if (isFileAddress(raw.replace(/^(["'])(.*)\1$/, "$2").trim())) {
              setAddressError("Open local files in the Browser tab of their project thread.");
              return;
            }
            try {
              const url = resolveAddressBarInput(
                raw,
                resolveSearchUrlTemplate(getClientSettings()),
              );
              act({ type: "visit", url });
              input.current?.blur();
            } catch {
              setAddressError("Enter a search or an HTTPS address.");
            }
          }}
        >
          <GlobeLockIcon className="hidden size-3.5 shrink-0 text-muted-foreground @min-[460px]/browser:block" />
          <input
            ref={input}
            aria-label="Persistent browser address"
            className="h-7 min-w-0 flex-1 bg-transparent text-sm outline-none"
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="none"
            placeholder="Search or enter an address"
            value={editing ?? state?.address ?? ""}
            onChange={(event) => {
              setAddressError(null);
              setEditing(event.target.value);
            }}
            onFocus={(event) => event.target.select()}
            onBlur={() => setEditing(null)}
            onKeyDown={(event) => {
              if (event.key === "Escape") event.currentTarget.blur();
            }}
          />
          {editing && (
            <button
              type="submit"
              className="cursor-pointer"
              aria-label="Go"
              onMouseDown={(event) => event.preventDefault()}
            >
              <ChevronRightIcon className="size-4" />
            </button>
          )}
        </form>
        {panel?.active &&
          panel.environmentId &&
          state?.active &&
          !state.loading &&
          !settings &&
          !state.error &&
          titlecatSiteUrl(state.address) && (
            <TitlecatRecordAction
              threadRef={workspaceBrowserRef(panel.environmentId)}
              persistentTab={state.active}
              rowAction={rowAction}
              url={state.address}
            />
          )}
        {state?.extensions.map((extension) => (
          <div
            key={extension.name}
            className={
              extension.name === "1Password" || extension.name === "Webshare"
                ? "contents"
                : "hidden @min-[485px]/browser:contents"
            }
          >
            <Button
              size="icon-sm"
              variant={state?.popup === extension.name ? "secondary" : "ghost"}
              aria-pressed={state?.popup === extension.name}
              disabled={extension.status !== "ready"}
              title={
                extension.name === "Webshare"
                  ? "Webshare · " + proxyStatus[state.proxy]
                  : extension.name
              }
              data-browser-extension={extension.name}
              aria-label={"Open " + extension.name + " extension"}
              onClick={() =>
                act(
                  extension.name === "1Password" && state.onePasswordReady === false
                    ? { type: "setup" }
                    : { type: "extension", name: extension.name },
                )
              }
            >
              <span className="relative">
                <ExtensionIcon extension={extension} small />
                {extension.name === "Webshare" && state.proxy !== "off" && (
                  <span
                    className={cn(
                      "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-1 ring-background",
                      state.proxy === "error" || state.proxy === "blocked"
                        ? "bg-destructive"
                        : state.proxy === "on"
                          ? "bg-success"
                          : "bg-warning",
                    )}
                    role="status"
                    aria-label={proxyStatus[state.proxy]}
                  />
                )}
              </span>
            </Button>
          </div>
        ))}
        <Button
          size="icon-sm"
          variant={settings ? "secondary" : "ghost-muted"}
          title="Browser settings"
          aria-label="Browser settings"
          aria-pressed={settings}
          onClick={() => setSettings(!settings)}
        >
          <SlidersHorizontalIcon />
        </Button>
      </div>
      {resumeSetup && (
        <div className="flex justify-center py-2">
          <Button size="sm" onClick={() => act({ type: "setup" })}>
            Continue 1Password setup
          </Button>
        </div>
      )}
      {state?.proxy === "blocked" && (
        <div role="alert" className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-sm">
          <span className="flex-1 basis-52">
            Webshare couldn’t restore your proxy. Browsing is paused.
          </span>
          {state.extensions.some((e) => e.name === "Webshare" && e.status === "loading") ? (
            <Spinner />
          ) : (
            <>
              <Button size="sm" onClick={() => act({ type: "retryExtension", name: "Webshare" })}>
                Retry Webshare
              </Button>
              <Button size="sm" variant="outline" onClick={() => act({ type: "useSystemProxy" })}>
                Use system connection for this session
              </Button>
            </>
          )}
        </div>
      )}
      {error && (
        <div role="alert" className="px-4 py-2 text-destructive text-sm">
          {error}
        </div>
      )}
      <div ref={viewport} className="relative min-h-0 flex-1">
        {!state && !failed && (
          <div
            role="status"
            className="flex justify-center gap-2 p-6 text-muted-foreground text-sm"
          >
            <Spinner />
            Opening Persistent browser…
          </div>
        )}
        {state && settings && <BrowserSettings state={state} send={act} />}
      </div>
    </div>
  );
}

export function WorkBrowserPage({ setup = false }: { readonly setup?: boolean }) {
  const login = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionId);
  const bridge = window.desktopBridge?.workBrowser;
  return bridge ? <Browser key={login} bridge={bridge} login={login} setup={setup} /> : null;
}
