import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { TITLECAT_REPOSITORY } from "@t3tools/shared/forkBrand";
import type { ReactNode } from "react";

import { NoProjectsHero } from "../../components/NoProjectsHero";
import { sortScopedProjectsForSidebar } from "../../components/Sidebar.logic";
import {
  useAllEnvironmentProjectSnapshotsReady,
  useProjects,
  useVisibleThreadShells,
} from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { allReachableShellsLiveAtom, liveShellEnvironmentIdsAtom } from "../../state/shell";
import { useTitlecatProject } from "../project/titlecatProject";
import { ChromeConnect } from "./ChromeConnect";
import { ChromeProjectConnection } from "./ChromeProjectConnection";

const TITLECAT_REPOSITORY_KEY = `github.com/${TITLECAT_REPOSITORY.toLowerCase()}`;

export function ChromeIndexLanding({
  renderDraft,
}: {
  readonly renderDraft: (project: EnvironmentProject) => ReactNode;
}) {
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

  if (project) return renderDraft(project);
  if (snapshotsReady) return <NoProjectsHero />;
  return <ChromeProjectConnection environments={enabled} settled={settled} />;
}
