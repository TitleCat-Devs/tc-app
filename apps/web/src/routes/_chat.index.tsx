import { workspaceAreaProps } from "../lib/workspaceFocus";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { TITLECAT_REPOSITORY } from "@t3tools/shared/forkBrand";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { isElectron } from "../env";
import { NoProjectsHero } from "../components/NoProjectsHero";
import { sortScopedProjectsForSidebar } from "../components/Sidebar.logic";
import { Button } from "../components/ui/button";
import { HostedEmptyState } from "../components/HostedEmptyState";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import {
  readProject,
  useAllEnvironmentProjectSnapshotsReady,
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useVisibleThreadShells,
} from "../state/entities";
import { useEnvironments } from "../state/environments";
import { allReachableShellsLiveAtom, liveShellEnvironmentIdsAtom } from "../state/shell";
import { ChromeConnect } from "../panther/chrome-extension/ChromeConnect";
import { ChromeProjectConnection } from "../panther/chrome-extension/ChromeProjectConnection";
import { useChromeDraftLandingBlocked } from "../panther/chrome-extension/ChromeCaptureQueue";
import { isChromeSidePanel } from "../panther/chrome-extension/runtime";
import { useTitlecatProject } from "../panther/project/titlecatProject";

const TITLECAT_REPOSITORY_KEY = `github.com/${TITLECAT_REPOSITORY.toLowerCase()}`;

function ChatIndexRouteView() {
  const { authGateState } = Route.useRouteContext();
  const { environments, isReady } = useEnvironments();

  if (authGateState.status === "hosted-static") {
    if (isChromeSidePanel()) return <ChromeIndexLanding />;
    if (!isReady) return null;
    if (environments.length === 0) return <HostedEmptyState />;
  }

  return <IndexDraftLanding />;
}

function IndexDraftLanding() {
  const projects = useProjects();
  const threads = useVisibleThreadShells();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const [project] = sortScopedProjectsForSidebar(
    projects.filter((project) => project.archivedAt == null),
    threads,
    "updated_at",
  );
  if (project) return <DraftLanding project={project} />;
  return bootstrapped ? <NoProjectsHero /> : null;
}

function ChromeIndexLanding() {
  const { environments, isReady } = useEnvironments();
  const projects = useProjects();
  const threads = useVisibleThreadShells();
  const settled = useAtomValue(allReachableShellsLiveAtom);
  const liveEnvironments = useAtomValue(liveShellEnvironmentIdsAtom);
  const snapshotsReady = useAllEnvironmentProjectSnapshotsReady();
  const { project: preferred } = useTitlecatProject();

  if (!isReady) return null;
  const enabled = environments.filter((environment) => environment.entry.enabled);
  if (enabled.length === 0) return <ChromeConnect hasSavedEnvironments={environments.length > 0} />;

  const recent = sortScopedProjectsForSidebar(
    projects.filter(
      (project) => project.archivedAt == null && liveEnvironments.has(project.environmentId),
    ),
    threads,
    "updated_at",
  );
  const project =
    (preferred && liveEnvironments.has(preferred.environmentId) ? preferred : undefined) ??
    recent.find(
      (project) => project.repositoryIdentity?.canonicalKey === TITLECAT_REPOSITORY_KEY,
    ) ??
    recent.find(
      (project) => project.repositoryIdentity?.origin?.canonicalKey === TITLECAT_REPOSITORY_KEY,
    ) ??
    recent.find(
      (project) =>
        !project.isScratch &&
        !project.repositoryIdentity &&
        project.title.toLowerCase() === "titlecat",
    ) ??
    (settled ? recent[0] : undefined);

  if (project) return <DraftLanding project={project} />;
  if (snapshotsReady) return <NoProjectsHero />;
  return <ChromeProjectConnection environments={enabled} settled={settled} />;
}

function DraftLanding({ project }: { readonly project: EnvironmentProject }) {
  const handleNewThread = useNewThreadHandler();
  const router = useRouter();
  const chromeCapturePending = useChromeDraftLandingBlocked();
  // Read at effect time; this page can stay mounted while the router is already navigating away.
  const isStillOnIndex = useEffectEvent(() => router.state.location.pathname === "/");
  const startedAttemptRef = useRef<number | null>(null);
  const [startState, setStartState] = useState({ failed: false, retryRequest: 0 });

  const attempt = startState.retryRequest;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts a draft in the landing project while still on the index
  useEffect(() => {
    // Starting a draft after the user has left would replace the page they picked.
    if (chromeCapturePending || startedAttemptRef.current === attempt || !isStillOnIndex()) {
      return;
    }
    const projectRef = scopeProjectRef(project.environmentId, project.id);
    if (readProject(projectRef) === null) {
      return;
    }
    startedAttemptRef.current = attempt;
    void handleNewThread(projectRef, { replace: true })
      .then((opened) => {
        if (opened === null) {
          setStartState((state) => ({ ...state, retryRequest: state.retryRequest + 1 }));
        }
      })
      .catch(() => {
        setStartState((state) => ({ ...state, failed: true }));
      });
  }, [attempt, chromeCapturePending, handleNewThread, project]);

  return startState.failed ? (
    <DraftStartError
      onRetry={() => {
        setStartState((state) => ({
          failed: false,
          retryRequest: state.retryRequest + 1,
        }));
      }}
    />
  ) : null;
}

function DraftStartError({ onRetry }: { readonly onRetry: () => void }) {
  const gt = useGT();
  const contentArea = workspaceAreaProps("home", 1, gt({ context: "the home screen" })`Home`);
  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <Empty className="flex-1">
        <EmptyHeader className="max-w-md">
          <EmptyTitle>
            <T>Couldn’t start a new thread</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>The project is still available. Try opening the draft again.</T>
          </EmptyDescription>
          <div className="mt-5 flex justify-center">
            <Button size="sm" onClick={onRetry}>
              <RefreshIcon size="md" />
              <T>Try again</T>
            </Button>
          </div>
        </EmptyHeader>
      </Empty>
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/")({
  component: ChatIndexRouteView,
});
