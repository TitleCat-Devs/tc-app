import type { ScopedThreadRef } from "@t3tools/contracts";

import type { ComposerThreadTarget } from "../../composerDraftStore";
import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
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
import { TitlecatSitePage } from "../titlecat-site/TitlecatSitePage";
import { attachWorkObjectsToComposer } from "./pantherComposerContextStore";
import { PantherPanelHostContext, parseHrefParts, type PantherPanelHost } from "./pantherRouter";
import { parsePantherHref, type PantherSurface } from "./pantherSurface";

function renderPantherRoute(href: string) {
  const { pathname } = parseHrefParts(href);
  if (pathname === "/home") return <HomePage />;
  if (pathname === "/mail") return <MailPage />;
  if (pathname === "/calendar") return <CalendarPage />;
  if (pathname === "/slack") return <SlackPage />;
  if (pathname === "/titlecat") return <TitlecatSitePage />;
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
  readonly composerDraftTarget: ComposerThreadTarget;
}) {
  const host: PantherPanelHost = {
    surfaceId: surface.id,
    section: surface.section,
    href: surface.href,
    active,
    threadRef,
    composerDraftTarget,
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
    attachToThread: ({ objects, links }) => {
      attachWorkObjectsToComposer({
        target: composerDraftTarget,
        threadRef,
        objects,
        links,
      });
    },
  };

  // Keep inactive Panther tabs mounted with `invisible` (never `display: none`) so embedded
  // Electron `<webview>`s (Slack, Calendar, TitleCat) stay alive and active huddles never drop.
  return (
    <div
      data-panther-panel-tab={surface.id}
      aria-hidden={active ? undefined : true}
      className={cn(
        active
          ? "relative z-10 flex min-h-0 flex-1 flex-col bg-background"
          : "pointer-events-none invisible absolute inset-0 -z-10 flex min-h-0 flex-col bg-background",
      )}
    >
      <PantherPanelHostContext value={host}>
        {renderPantherRoute(surface.href)}
      </PantherPanelHostContext>
    </div>
  );
}

/**
 * Keeps all open Panther workspace tabs for a thread mounted inside T3's right panel so switching
 * between Slack, Mail, CRM, Calendar, Diff, and Browser tabs is instant.
 */
export function PantherRightPanelHost({
  surfaces,
  activeSurfaceId,
  visible,
  threadRef,
  composerDraftTarget,
}: {
  readonly surfaces: ReadonlyArray<PantherSurface>;
  readonly activeSurfaceId: string | null;
  readonly visible: boolean;
  readonly threadRef: ScopedThreadRef;
  readonly composerDraftTarget: ComposerThreadTarget;
}) {
  if (surfaces.length === 0) return null;
  return (
    <>
      {surfaces.map((surface) => (
        <PantherTabPane
          key={surface.id}
          surface={surface}
          active={visible && activeSurfaceId === surface.id}
          threadRef={threadRef}
          composerDraftTarget={composerDraftTarget}
        />
      ))}
    </>
  );
}
