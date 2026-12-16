import { useNavigate } from "@tanstack/react-router";
import {
  ArchiveIcon,
  BotIcon,
  Building2Icon,
  CircleDotIcon,
  FileSearchIcon,
  HashIcon,
  HeadphonesIcon,
  LayersIcon,
  MailIcon,
  NotebookTextIcon,
  Repeat2Icon,
  SearchIcon,
  TriangleAlertIcon,
  UsersRoundIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import {
  ADDON_ICON_CLASS,
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
  type CommandPaletteSubmenuItem,
  type CommandPaletteView,
} from "../components/CommandPalette.logic";
import { useRightPanelStore } from "../rightPanelStore";
import { isChromeSidePanel } from "./chrome-extension/runtime";
import { useCachedCrmViews } from "./crm/crmData";
import { hasGranolaBridge, useGranolaGeneration } from "./granola/granola";
import { useOpenOwnedThread } from "./links/useOpenOwnedThread";
import { useCachedMailAccounts } from "./mail/useMailAccounts";
import { parsePantherHref } from "./panel/pantherSurface";
import { useWorkspacePanelRef } from "./panel/workspaceNavigation";
import { inspectRecordHref } from "./records/recordInspector";
import { readOwnedTeamThreadRef } from "./team-sessions/teamSessionsApi";
import { onTeamThreadsChanged } from "./team-sessions/useSessionQuery";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "./titlecat/titlecatSession";
import { useTitlecatSignedIn } from "./useTitlecatQuery";
import {
  SEARCH_SCOPES,
  WORKSPACE_SEARCH_QUERY,
  canSearchWorkspace,
  directWorkspaceResult,
  searchScope,
  searchWorkspace,
  workspaceSearchQuery,
  type WorkspaceSearchResult,
  type WorkspaceSearchScope,
} from "./workspaceSearch";

const PREFIX = "panther-search:";

export function workspaceSearchIntent(query: string) {
  return query === WORKSPACE_SEARCH_QUERY && !isChromeSidePanel()
    ? workspaceSearchMenu("titlecat")
    : null;
}

const ICONS: Record<WorkspaceSearchResult["scope"], LucideIcon> = {
  titlecat: SearchIcon,
  customers: Building2Icon,
  issues: CircleDotIcon,
  files: FileSearchIcon,
  mail: MailIcon,
  support: HeadphonesIcon,
  meetings: NotebookTextIcon,
  sessions: UsersRoundIcon,
  archive: ArchiveIcon,
  slack: HashIcon,
};

function useOpenDestination() {
  const navigate = useNavigate();
  const threadRef = useWorkspacePanelRef();
  return async (href: string) => {
    const target = parsePantherHref(href);
    if (threadRef && target) {
      useRightPanelStore.getState().openPanther(threadRef, target);
      return;
    }
    await navigate({ href });
  };
}

export function useWorkspaceDestinations() {
  const open = useOpenDestination();
  const views = useCachedCrmViews();
  const accounts = useCachedMailAccounts();
  function link(
    title: string,
    href: string,
    Icon: LucideIcon,
    ...terms: string[]
  ): CommandPaletteActionItem {
    return {
      kind: "action",
      value: `action:workspace-link:${href}`,
      searchTerms: [title, ...terms],
      title,
      icon: <Icon className={ITEM_ICON_CLASS} />,
      run: () => open(href),
    };
  }
  return [
    ...(accounts?.support === null
      ? []
      : [link("Open Support inbox", "/mail?mailbox=support", HeadphonesIcon, "support mail")]),
    link("Open all CRM mail", "/mail?mailbox=crm", MailIcon, "shared mail", "teammate"),
    link("Review handovers", "/sessions?view=handovers", Repeat2Icon, "incoming", "handoffs"),
    link("Open Kit activity", "/home?view=automations", BotIcon, "automation", "triage"),
    ...(views ?? []).map((view) =>
      link(view.name, `/crm?view=${encodeURIComponent(view.id)}`, LayersIcon, "crm", "issue view"),
    ),
  ];
}

export function workspaceSearchMenu(
  scope: WorkspaceSearchScope,
  initialQuery = "",
): CommandPaletteSubmenuItem {
  const Icon = ICONS[scope];
  const label = SEARCH_SCOPES[scope];
  const title = initialQuery ? `${label} for “${initialQuery}”` : label;
  const value = PREFIX + scope;
  return {
    kind: "submenu",
    value: initialQuery ? value + ":query" : value,
    title,
    ...(scope === "files"
      ? { description: "File number, address, ID, TitleCat link or rec:12345" }
      : {}),
    ...(scope === "titlecat"
      ? { description: "Companies, people, issues and files" }
      : {
          titleTrailingContent: (
            <span aria-hidden className="ml-auto pl-2 font-mono text-2xs text-muted-foreground">
              {scope}:
            </span>
          ),
        }),
    searchTerms: [
      label,
      "find",
      "search",
      "customers",
      "records",
      "company",
      "contacts",
      "meetings",
      "files",
      ...(scope === "files"
        ? ["orders", "commitments", "recordings", "feedback", "Kit fixes"]
        : []),
    ],
    icon: <Icon className={ITEM_ICON_CLASS} />,
    addonIcon: <Icon className={ADDON_ICON_CLASS} />,
    initialQuery,
    groups: [{ value, label, items: [] }],
  };
}

function statusGroup(label: string, warning = false): CommandPaletteGroup {
  const Icon = warning ? TriangleAlertIcon : SearchIcon;
  return {
    value: PREFIX + "status",
    label: "TitleCat",
    items: [
      {
        kind: "action",
        value: PREFIX + "message",
        title: label,
        searchTerms: [],
        icon: <Icon className={ITEM_ICON_CLASS} />,
        disabled: true,
        run: () => Promise.resolve(),
      },
    ],
  };
}

function scopePicker(showSupport: boolean): CommandPaletteGroup {
  return {
    value: PREFIX + "scopes",
    label: "Search TitleCat or choose a source",
    items: Object.keys(SEARCH_SCOPES).flatMap((key) => {
      if (key === "meetings" && !hasGranolaBridge()) return [];
      if (key === "support" && !showSupport) return [];
      const scope = searchScope(key);
      return scope && scope !== "titlecat" ? [workspaceSearchMenu(scope)] : [];
    }),
  };
}

type Matches = Awaited<ReturnType<typeof searchWorkspace>> & {
  readonly key: string;
  readonly searching?: boolean;
};

export function useWorkspaceSearchGroups(input: {
  readonly localGroups: ReadonlyArray<CommandPaletteGroup>;
  readonly query: string;
  readonly currentView: CommandPaletteView | null;
  readonly disabled: boolean;
}): ReadonlyArray<CommandPaletteGroup> {
  const { localGroups, query, currentView } = input;
  const group = currentView?.groups[0]?.value;
  const selected = group?.startsWith(PREFIX) ? searchScope(group.slice(PREFIX.length)) : undefined;
  const enabled =
    !isChromeSidePanel() && !input.disabled && (currentView === null || selected !== undefined);
  const { scope, text } = workspaceSearchQuery(query, selected);
  const direct =
    enabled && scope !== "sessions" && scope !== "archive" ? directWorkspaceResult(text) : null;
  const open = useOpenDestination();
  const openOriginal = useOpenOwnedThread();
  const signedIn = useTitlecatSignedIn();
  const accounts = useCachedMailAccounts();
  const epoch = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionEpoch);
  const generation = useGranolaGeneration();
  const desktopRequired = scope === "meetings" && !hasGranolaBridge();
  const [matches, setMatches] = useState<Matches | null>(null);
  const key =
    enabled && signedIn && !direct && scope && !desktopRequired && canSearchWorkspace(text, scope)
      ? `${epoch}:${scope}:${scope === "meetings" ? generation : 0}:${text}`
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel stale remote searches as the employee types or switches accounts.
  useEffect(() => {
    if (!key || !scope) return;
    let pending: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const run = () => {
      const controller = new AbortController();
      pending = controller;
      const { signal } = controller;
      void searchWorkspace(scope, text, signal, (results) => {
        if (!signal.aborted)
          setMatches({ key, results, searching: true, incomplete: false, moreFiles: false });
      }).then(
        (result) => {
          if (!signal.aborted) setMatches({ key, ...result });
        },
        () => {
          if (!signal.aborted) setMatches({ key, results: [], incomplete: true, moreFiles: false });
        },
      );
    };
    timer = setTimeout(run, 250);
    const refresh = () => {
      pending?.abort();
      clearTimeout(timer);
      setMatches(null);
      if (!document.hidden) timer = setTimeout(run, 150);
    };
    const stop = scope === "sessions" ? onTeamThreadsChanged(refresh) : undefined;
    if (stop) document.addEventListener("visibilitychange", refresh);
    return () => {
      clearTimeout(timer);
      pending?.abort();
      stop?.();
      if (stop) {
        document.removeEventListener("visibilitychange", refresh);
        setMatches(null);
      }
    };
  }, [scope, text, key]);

  if (!enabled) return localGroups;
  function action(result: WorkspaceSearchResult): CommandPaletteActionItem {
    const Icon = ICONS[result.scope];
    return {
      kind: "action",
      value: PREFIX + result.href,
      title: result.title,
      description: result.detail,
      searchTerms: [],
      icon: <Icon className={ITEM_ICON_CLASS} />,
      run: async () => {
        if (
          result.scope === "files" &&
          inspectRecordHref(result.href, !direct && scope ? `${scope}: ${text}` : undefined)
        )
          return;
        const { original } = result;
        if (original) {
          await openOriginal(
            original.ref ?? ((signal) => readOwnedTeamThreadRef(original.id, signal)),
            { fallback: () => open(result.href) },
          );
          return;
        }
        await open(result.href);
      },
    };
  }
  if (direct) return [{ value: PREFIX + "direct", label: "TitleCat", items: [action(direct)] }];
  if (!scope) {
    if (!canSearchWorkspace(text)) return localGroups;
    const invite = {
      value: PREFIX + "start",
      label: "Workspace",
      items: [workspaceSearchMenu("titlecat", text)],
    };
    // Keep T3's first local match and its keyboard behavior.
    return [...localGroups.slice(0, 1), invite, ...localGroups.slice(1)];
  }
  if (!signedIn) return [];
  if (!text && scope === "titlecat") return [scopePicker(accounts?.support !== null)];
  if (!text && scope === "files")
    return [
      statusGroup(
        "Enter a file number, address, ID or TitleCat link. Use rec:12345 for a recording.",
      ),
    ];
  if (!key && scope === "files" && /^rec:/i.test(text))
    return [statusGroup("Enter the full reception number after rec: using 3 to 64 characters.")];
  if (desktopRequired) return [statusGroup("Use Panther desktop to search your Granola meetings")];
  if (!key)
    return [
      statusGroup(
        text.length < 2
          ? `${SEARCH_SCOPES[scope]} · Enter at least 2 characters`
          : "Use a short name, email or record number",
      ),
    ];
  if (matches?.key !== key) return [statusGroup(`Searching · ${SEARCH_SCOPES[scope]}`)];
  const groups: CommandPaletteGroup[] = [];
  for (const id of new Set(matches.results.map((result) => result.scope))) {
    if (id === "slack") continue;
    const items = matches.results.filter((result) => result.scope === id).map(action);
    const label =
      id === "files" && matches.moreFiles
        ? `Files and recordings · First ${items.length} matches. Refine your search to see others.`
        : SEARCH_SCOPES[id];
    groups.push({ value: PREFIX + id, label, items });
  }
  if (scope === "meetings" && (!matches.results.length || matches.incomplete)) {
    if (!matches.incomplete) groups.push(statusGroup("No matching meetings"));
    groups.push({
      value: PREFIX + "library",
      label: "Granola",
      items: [
        action({
          scope: "meetings",
          title: matches.incomplete
            ? "Couldn’t search meetings. Check your Granola connection"
            : "Browse all meetings in Granola",
          href: "/granola",
        }),
      ],
    });
  } else if (matches.searching) {
    groups.push(statusGroup("Searching · Team sessions"));
  } else if (matches.incomplete) {
    groups.push(
      statusGroup(
        scope === "titlecat" || (scope === "sessions" && matches.results.length > 0)
          ? "Some sources couldn’t be searched"
          : `Couldn’t search ${SEARCH_SCOPES[scope]}`,
        true,
      ),
    );
  } else if (!groups.length) groups.push(statusGroup(`No matches · ${SEARCH_SCOPES[scope]}`));
  return groups;
}
