import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  createContext,
  lazy,
  Suspense,
  use,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import type { ComposerThreadTarget } from "../../composerDraftStore";
import { cn } from "../../lib/utils";
import { HiddenThreadContext } from "../../components/chat/backgroundThread";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { CalendarPage } from "../calendar/CalendarPage";
import { CrmDraftPage } from "../crm/CrmDraftPage";
import { CrmIssuePage } from "../crm/CrmIssuePage";
import { CrmIssuesPage } from "../crm/CrmIssuesPage";
import { CrmCompaniesPage, CrmPeoplePage, CrmProjectsPage } from "../crm/CrmRecordLists";
import {
  CrmCompanyPage,
  CrmPersonPage,
  CrmProjectPage,
  CrmThreadPage,
} from "../crm/CrmRecordPages";
import { HomePage } from "../home/HomePage";
import { MailPage } from "../mail/MailPage";
import { SlackPage } from "../slack/SlackPage";
import { TeamFeedPage } from "../team/TeamFeedPage";
import { attachWorkObjectsToComposer } from "./pantherComposerContextStore";
import {
  PantherPanelHostContext,
  parseHrefParts,
  type PantherWorkspaceHost,
} from "./pantherRouter";
import { parsePantherHref, supportsWorkBrowser, type PantherSurface } from "./pantherSurface";
import { revealPantherThread } from "./usePromotePageToPanel";

const GranolaPage = lazy(async () => ({
  default: (await import("../granola/GranolaPage")).GranolaPage,
}));
const TeamSessionsPage = lazy(async () => ({
  default: (await import("../team-sessions/TeamSessionsPage")).TeamSessionsPage,
}));
const RecordsPage = lazy(async () => ({
  default: (await import("../records/RecordsPage")).RecordsPage,
}));

const WorkBrowserPage = lazy(async () => ({
  default: (await import("../work-browser/WorkBrowserPage")).WorkBrowserPage,
}));

function renderPantherRoute(href: string) {
  if (supportsWorkBrowser() && href === "/browser?persistent=1") return <WorkBrowserPage />;
  const { pathname } = parseHrefParts(href);
  if (pathname === "/home") return <HomePage />;
  if (pathname === "/mail") return <MailPage />;
  if (pathname === "/granola") return <GranolaPage />;
  if (pathname === "/sessions") return <TeamSessionsPage />;
  if (pathname === "/records") return <RecordsPage />;
  if (pathname === "/calendar") return <CalendarPage />;
  if (pathname === "/slack") return <SlackPage />;
  if (pathname === "/crm") return <CrmIssuesPage />;
  if (pathname.startsWith("/crm/issues/")) return <CrmIssuePage />;
  if (pathname.startsWith("/crm/drafts/")) return <CrmDraftPage />;
  if (pathname === "/crm/companies") return <CrmCompaniesPage />;
  if (pathname.startsWith("/crm/companies/")) return <CrmCompanyPage />;
  if (pathname === "/crm/people") return <CrmPeoplePage />;
  if (pathname.startsWith("/crm/people/")) return <CrmPersonPage />;
  if (pathname === "/crm/projects") return <CrmProjectsPage />;
  if (pathname.startsWith("/crm/projects/")) return <CrmProjectPage />;
  if (pathname.startsWith("/crm/threads/")) return <CrmThreadPage />;
  if (pathname === "/crm/teams" || pathname.startsWith("/crm/teams/")) return <TeamFeedPage />;
  return <HomePage />;
}

function PantherTabPane({
  surface,
  active,
  threadRef,
  composerDraftTarget,
}: {
  readonly surface: PantherSurface;
  readonly active: boolean;
  readonly threadRef: ScopedThreadRef;
  readonly composerDraftTarget: ComposerThreadTarget | null;
}) {
  const host: PantherWorkspaceHost = {
    environmentId: threadRef.environmentId,
    surfaceId: surface.id,
    section: surface.section,
    href: surface.href,
    active,
    navigateHref: (nextHref) => {
      const parsed = parsePantherHref(nextHref);
      if (parsed === null) return;
      const store = useRightPanelStore.getState();
      if (parsed.section === surface.section) {
        store.updatePantherSurface(threadRef, surface.id, {
          href: parsed.href,
          title: undefined,
        });
      } else {
        store.openPanther(threadRef, parsed);
      }
    },
    setTitle: (title) => {
      if ((surface.title ?? undefined) === (title ?? undefined)) return;
      useRightPanelStore.getState().updatePantherSurface(threadRef, surface.id, { title });
    },
    ...(composerDraftTarget === null
      ? { threadRef: null, composerDraftTarget: null }
      : {
          threadRef,
          composerDraftTarget,
          attachToThread: ({ objects, links }) => {
            attachWorkObjectsToComposer({
              target: composerDraftTarget,
              threadRef,
              objects,
              links,
            });
            revealPantherThread(threadRef);
          },
        }),
  };

  // Keep inactive Panther tabs mounted with `invisible` (never `display: none`) so embedded
  // Electron `<webview>`s (Slack, Calendar, TitleCat) stay alive and active huddles never drop.
  return (
    <div
      data-panther-panel-tab={surface.id}
      aria-hidden={active ? undefined : true}
      inert={!active}
      className={cn(
        active
          ? "relative z-10 flex min-h-0 flex-1 flex-col bg-background"
          : "pointer-events-none invisible absolute inset-0 -z-10 flex min-h-0 flex-col bg-background",
      )}
    >
      <PantherPanelHostContext value={host}>
        <Suspense
          fallback={
            <div role="status" className="m-auto text-sm text-muted-foreground">
              Opening workspace…
            </div>
          }
        >
          {renderPantherRoute(surface.href)}
        </Suspense>
      </PantherPanelHostContext>
    </div>
  );
}

interface PanelSlot {
  readonly threadRef: ScopedThreadRef;
  readonly composerDraftTarget: ComposerThreadTarget | null;
  readonly visible: boolean;
}

function PantherTabPanes({ threadRef, composerDraftTarget, visible }: PanelSlot) {
  const panel = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, threadRef),
  );
  return (
    <>
      {panel.surfaces.map((surface) =>
        surface.kind === "panther" ? (
          <PantherTabPane
            key={surface.id}
            surface={surface}
            active={visible && panel.isOpen && panel.activeSurfaceId === surface.id}
            threadRef={threadRef}
            composerDraftTarget={composerDraftTarget}
          />
        ) : null,
      )}
    </>
  );
}

function panelDestination(show: (slot: PanelSlot) => void) {
  const container = document.createElement("div");
  container.className = "contents";
  // Chromium resets scroll offsets when a subtree leaves the document. Only measure
  // elements a user has scrolled, and only while moving between panel hosts.
  container.addEventListener(
    "scroll",
    ({ target }) => {
      if (target instanceof HTMLElement && !target.hasAttribute("data-panther-scrolled")) {
        target.setAttribute("data-panther-scrolled", "");
      }
    },
    true,
  );
  let offsets: { element: HTMLElement; top: number; left: number }[] = [];
  function attach(node: HTMLDivElement) {
    node.append(container);
    for (const { element, top, left } of offsets) {
      element.scrollTo({ top, left, behavior: "instant" });
    }
    offsets = [];
    return () => {
      offsets = Array.from(
        container.querySelectorAll<HTMLElement>("[data-panther-scrolled]"),
        (element) => ({ element, top: element.scrollTop, left: element.scrollLeft }),
      );
      container.remove();
    };
  }
  return { container, show, attach };
}

const PanelDestination = createContext<ReturnType<typeof panelDestination> | null>(null);

// The chat subtree is keyed by draft. Keep a single React owner above it so changing the
// layout preserves unsaved input and scroll. Electron's webviews live outside this portal.
export function PantherWorkspaceProvider({ children }: { readonly children: ReactNode }) {
  const [slot, show] = useState<PanelSlot | null>(null);
  const [destination] = useState(() => panelDestination(show));
  return (
    <PanelDestination value={destination}>
      {children}
      {slot &&
        createPortal(
          <PantherTabPanes key={slot.threadRef.environmentId} {...slot} />,
          destination.container,
        )}
    </PanelDestination>
  );
}

export function PantherRightPanelHost({ threadRef, composerDraftTarget, visible }: PanelSlot) {
  const destination = use(PanelDestination);
  const hidden = use(HiddenThreadContext);
  const portal = useOwnerWindow() === window ? destination : null;
  const host = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- move the persistent page subtree only when the standalone or chat host changes
  useLayoutEffect(() => {
    if (portal && host.current) return portal.attach(host.current);
  }, [portal]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publish the current host's real composer and visibility to the portaled pages before paint
  useLayoutEffect(() => {
    if (!portal) return;
    portal.show({ threadRef, composerDraftTarget, visible: visible && !hidden });
    return () => portal.show({ threadRef, composerDraftTarget, visible: false });
  }, [composerDraftTarget, hidden, portal, threadRef, visible]);

  return portal ? (
    <div className="contents" ref={host} />
  ) : (
    <PantherTabPanes
      threadRef={threadRef}
      composerDraftTarget={composerDraftTarget}
      visible={visible && !hidden}
    />
  );
}
