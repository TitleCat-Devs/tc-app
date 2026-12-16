import type { WorkBrowserBridge, WorkBrowserState, WorkBrowserAction } from "@t3tools/contracts";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Toolbar, ToolbarButton } from "@ui-sdk/react/toolbar";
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
import { useEffectEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { registerCommands } from "../../shortcuts/dispatcher";
import { resolveAddressBarInput, resolveSearchUrlTemplate } from "@t3tools/shared/preview";
import { getClientSettings } from "../../hooks/useSettings";
import { isFileAddress } from "../browser/useOpenFileAddress";
import { PANTHER_PAGE_CONTENT } from "../PantherPage";
import { usePageRefresh } from "../pageShortcuts";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { workspaceBrowserRef } from "../panel/workspaceBrowser";
import { titlecatSiteUrl } from "../records/recordLinks";
import { TitlecatRecordAction } from "../titlecat-site/TitlecatRecordAction";
import { Button } from "../../components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { ScrollArea } from "../../components/ui/scroll-area";
import { Spinner } from "../../components/ui/spinner";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { useWorkBrowser } from "./useWorkBrowser";
import { useWorkBrowserProfile } from "./workBrowserProfile";

type Extension = WorkBrowserState["extensions"][number];
const privacyNote = "Tabs stay on this Mac, outside the agent’s browser tools.";
const descriptions = {
  "1Password": "Fill logins and use saved passkeys.",
  TitleCat: "Work with Qualia and Settlor orders.",
  Granola: "Connect Google Meet to Granola.",
  Webshare: "Use a proxy for these tabs.",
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
  const size = small ? "size-4" : "size-5";
  return extension.icon ? (
    <img src={extension.icon} className={cn(size, "shrink-0 object-contain")} alt="" />
  ) : (
    <PuzzleIcon aria-hidden className={cn(size, "shrink-0 text-muted-foreground")} />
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
      <div className={cn(PANTHER_PAGE_CONTENT, "py-5")}>
        <h1 className="font-semibold text-lg">Browser settings</h1>
        <p className="mt-1 text-pretty text-muted-foreground text-sm">{privacyNote}</p>
        <h2 className="mt-6 border-border/60 border-b pb-2 font-medium text-muted-foreground text-xs">
          Extensions
        </h2>
        {state.extensions.map((extension) => {
          const ready = extension.status === "ready";
          return (
            <div
              key={extension.name}
              className="flex items-center gap-3 border-border/60 border-b py-3"
            >
              <ExtensionIcon extension={extension} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <h3 className="font-medium text-sm">{extension.name}</h3>
                  <span className="text-muted-foreground text-xs tabular-nums">
                    {ready && extension.version
                      ? extension.version
                      : statusLabels[extension.status]}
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
                <Button
                  size="sm"
                  aria-label="Set up 1Password"
                  onClick={() => send({ type: "setup" })}
                >
                  Set up
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={(ready ? "Open " : "Retry loading ") + extension.name}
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
        <div className="mt-5">
          <Button size="sm-multiline" variant="outline" onClick={() => send({ type: "clear" })}>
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
  profile,
  setup,
}: {
  bridge: WorkBrowserBridge;
  login: string;
  profile: string;
  setup: boolean;
}) {
  const panel = usePantherPanelHost();
  const errorId = useId();
  const [wide, setWide] = useState(false);
  const [addressError, setAddressError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const {
    state,
    input,
    focus,
    tabs,
    viewport,
    rowAction,
    send,
    failed,
    resumeSetup,
    settings,
    refreshSettings,
    setSettings,
  } = useWorkBrowser(bridge, login, profile, setup);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the active tab visible on resize and remove hidden extensions from the toolbar's arrow navigation
  useLayoutEffect(() => {
    if (!viewport.current) return;
    return observeResize(viewport.current, ([entry]) => {
      if (entry) setWide(entry.contentRect.width >= 485);
      tabs.current
        ?.querySelector('[aria-selected="true"]')
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  }, [viewport, tabs]);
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
  const reload = () => {
    if (settings) refreshSettings();
    else if (state?.address) act({ type: "reload" });
  };
  usePageRefresh(reload);
  const onShortcut = useEffectEvent((event: KeyboardEvent, command: "new" | "close" | "focus") => {
    if (!state || state.active === null) return false;
    event.preventDefault();
    if (event.repeat) return;
    if (command === "new") openTab();
    else if (command === "focus") focus();
    else act({ type: "close", tab: state.active });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- match the native page shortcuts while the browser toolbar owns keyboard focus
  useLayoutEffect(() => {
    if (panel?.active === false) return;
    return registerCommands(
      {
        "rightPanel.new": (event) => onShortcut(event, "new"),
        "rightPanel.close": (event) => onShortcut(event, "close"),
        "preview.focusUrl": (event) => onShortcut(event, "focus"),
      },
      {
        capture: true,
        context: () => ({ previewFocus: true, rightPanelOpen: true }),
        when: ({ target }) => target instanceof Node && !!root.current?.contains(target),
      },
    );
  }, [panel?.active]);
  const error = failed
    ? "Couldn’t reach Persistent browser. Close and reopen this tab."
    : (addressError ?? state?.error);
  const blank =
    state &&
    !setup &&
    !state.address &&
    !state.loading &&
    !state.popup &&
    !error &&
    state.proxy !== "blocked";
  return (
    <Tabs
      ref={root}
      data-agent-hidden=""
      value={state?.active?.toString() ?? null}
      onValueChange={(value, details) => {
        if (value !== null && details.reason !== "item-removed")
          act({ type: "select", tab: Number(value) });
      }}
      className="@container/browser flex min-h-0 min-w-0 flex-1 flex-col bg-background"
    >
      {state && (
        <div className="flex shrink-0 items-center gap-1 bg-muted/50 px-1.5 py-1">
          <ScrollArea
            radius="none"
            focusRing={false}
            scrollFade
            hideScrollbars
            className="h-auto min-w-0 w-auto"
          >
            <TabsList
              ref={tabs}
              aria-label="Browser tabs"
              className="flex min-w-0 items-center gap-0.5"
            >
              {state.tabs.map((tab) => (
                <div key={tab.id} className="group/tab relative flex w-52 min-w-32 items-center">
                  <TabsTab
                    value={String(tab.id)}
                    title={tab.title}
                    aria-keyshortcuts="Delete Backspace Meta+W"
                    className="h-7.5 w-full cursor-pointer truncate rounded-md ps-2.5 pe-8 text-start text-muted-foreground text-xs not-data-selected:group-hover/tab:bg-foreground/5 group-hover/tab:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-selected:bg-foreground/10 data-selected:text-foreground"
                    onClick={() => setSettings(false)}
                    onKeyDown={(event) => {
                      if (
                        (event.key === "Delete" || event.key === "Backspace") &&
                        !event.altKey &&
                        !event.ctrlKey &&
                        !event.metaKey &&
                        !event.shiftKey
                      ) {
                        event.preventDefault();
                        if (!event.repeat) act({ type: "close", tab: tab.id });
                      }
                    }}
                    onAuxClick={(event) => {
                      if (event.button === 1) act({ type: "close", tab: tab.id });
                    }}
                  >
                    {tab.title}
                  </TabsTab>
                  <div className="absolute end-0.5 group-focus-within/tab:opacity-100 group-hover/tab:opacity-100 group-has-data-selected/tab:opacity-100 pointer-fine:opacity-0">
                    <Button
                      variant="ghost-muted"
                      size="icon-xs"
                      title="Close tab (⌘W)"
                      tabIndex={-1}
                      aria-label={"Close " + tab.title}
                      onClick={() => act({ type: "close", tab: tab.id })}
                    >
                      <XIcon />
                    </Button>
                  </div>
                </div>
              ))}
            </TabsList>
          </ScrollArea>
          <Button
            size="icon-sm"
            variant="ghost-muted"
            title="New browser tab (⌘T)"
            aria-keyshortcuts="Meta+T"
            aria-label="New browser tab"
            onClick={openTab}
          >
            <PlusIcon />
          </Button>
        </div>
      )}
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 border-border/65 border-b px-1.5 py-1 @min-[520px]/browser:gap-2">
        <Toolbar aria-label="Page navigation" className="flex items-center gap-0.5">
          <ToolbarButton
            render={<Button size="icon-sm" variant="ghost-muted" />}
            disabled={!settings && !state?.back}
            focusableWhenDisabled={false}
            title="Back"
            aria-label="Back"
            onClick={() => (settings ? setSettings(false) : act({ type: "back" }))}
          >
            <ArrowLeftIcon />
          </ToolbarButton>
          <ToolbarButton
            render={<Button size="icon-sm" variant="ghost-muted" />}
            disabled={!state?.forward}
            focusableWhenDisabled={false}
            title="Forward"
            aria-label="Forward"
            onClick={() => act({ type: "forward" })}
          >
            <ArrowRightIcon />
          </ToolbarButton>
          <ToolbarButton
            render={<Button size="icon-sm" variant="ghost-muted" />}
            disabled={!settings && !state?.address}
            focusableWhenDisabled={false}
            title="Reload (⌘R)"
            aria-keyshortcuts="Meta+R"
            aria-label="Reload"
            onClick={reload}
          >
            {!settings && state?.loading ? <Spinner /> : <RotateCwIcon />}
          </ToolbarButton>
        </Toolbar>
        <form
          className="min-w-0 grow basis-36"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) {
              setEditing(null);
              setAddressError(null);
            }
          }}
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
          <InputGroup>
            <InputGroupInput
              ref={input}
              nativeInput
              aria-label="Persistent browser address"
              aria-keyshortcuts="Meta+L"
              aria-invalid={addressError ? true : undefined}
              aria-describedby={addressError ? errorId : undefined}
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="none"
              placeholder="Search or enter URL"
              value={editing ?? state?.address ?? ""}
              onChange={(event) => {
                setAddressError(null);
                setEditing(event.target.value);
              }}
              onFocus={(event) => event.target.select()}
              onKeyDown={(event) => {
                if (event.key === "Escape") event.currentTarget.blur();
              }}
            />
            {wide && (
              <InputGroupAddon>
                <GlobeLockIcon aria-hidden className="size-3.5 text-muted-foreground" />
              </InputGroupAddon>
            )}
            {editing?.trim() && (
              <InputGroupAddon align="inline-end">
                <Button
                  type="submit"
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label="Go"
                  onMouseDown={(event) => event.preventDefault()}
                >
                  <ChevronRightIcon />
                </Button>
              </InputGroupAddon>
            )}
          </InputGroup>
        </form>
        <div className="flex shrink-0 items-center gap-1 @min-[520px]/browser:gap-2">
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
          <Toolbar aria-label="Extensions and settings" className="flex items-center gap-0.5">
            {state?.extensions
              .filter(
                (extension) =>
                  wide || extension.name === "1Password" || extension.name === "Webshare",
              )
              .map((extension) => (
                <ToolbarButton
                  key={extension.name}
                  render={
                    <Button
                      size="icon-sm"
                      variant={state?.popup === extension.name ? "secondary" : "ghost"}
                    />
                  }
                  aria-pressed={state?.popup === extension.name}
                  disabled={extension.status !== "ready"}
                  focusableWhenDisabled={false}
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
                </ToolbarButton>
              ))}
            <ToolbarButton
              render={<Button size="icon-sm" variant={settings ? "secondary" : "ghost-muted"} />}
              title="Browser settings"
              aria-label="Browser settings"
              aria-pressed={settings}
              onClick={() => setSettings(!settings)}
            >
              <SlidersHorizontalIcon />
            </ToolbarButton>
          </Toolbar>
        </div>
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
              <Button
                size="sm-multiline"
                className="max-w-full"
                variant="outline"
                onClick={() => act({ type: "useSystemProxy" })}
              >
                Use system connection for this session
              </Button>
            </>
          )}
        </div>
      )}
      {error && (
        <div id={errorId} role="alert" className="px-4 py-2 text-destructive text-sm">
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
        {state?.tabs.map((tab) => (
          <TabsPanel
            key={tab.id}
            value={String(tab.id)}
            keepMounted
            tabIndex={settings || blank ? undefined : -1}
            className="absolute inset-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          >
            {state.active === tab.id && settings && <BrowserSettings state={state} send={act} />}
            {state.active === tab.id && !settings && blank && (
              <p className="px-6 pt-8 text-balance text-center text-muted-foreground text-xs">
                {privacyNote}
              </p>
            )}
          </TabsPanel>
        ))}
      </div>
    </Tabs>
  );
}

export function WorkBrowserPage({ setup = false }: { readonly setup?: boolean }) {
  const owner = useWorkBrowserProfile();
  const bridge = window.desktopBridge?.workBrowser;
  if (!bridge) return null;
  return owner ? (
    <Browser
      key={`${owner.login}:${owner.profile}`}
      bridge={bridge}
      login={owner.login}
      profile={owner.profile}
      setup={setup}
    />
  ) : (
    <div className="grid grow place-items-center">
      <Spinner />
    </div>
  );
}
