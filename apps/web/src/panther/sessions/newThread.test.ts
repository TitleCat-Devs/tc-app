import {
  scopedProjectKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";

import { toastManager } from "../../components/ui/toast";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { useRightPanelStore } from "../../rightPanelStore";
import * as environments from "../../state/environments";
import * as access from "../../state/session";
import * as shell from "../../state/shell";
import type { Project } from "../../types";
import * as checkout from "../project/titlecatProject";
import * as auth from "../titlecat/titlecatSession";
import { openPantherDraft, workspaceOwnsNewThread } from "./newThread";

const primary = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const projectRef = scopeProjectRef(primary, ProjectId.make("scratch"));
const opened = { draftId: DraftId.make("draft"), threadId: ThreadId.make("pending") };

const project: Project = {
  id: projectRef.projectId,
  environmentId: primary,
  title: "Scratch",
  isScratch: true,
  workspaceRoot: "/local/scratch",
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  scripts: [],
};

function scratch() {
  return {
    scratchEnvironmentId: () => remote,
    scratchWorkspaceRootFor: (id: EnvironmentId | null) =>
      id === primary ? null : "/remote/scratch",
    openScratchProject: vi.fn(async () => project),
    startScratchThread: vi.fn(),
  };
}

function prepareDraft() {
  const panel = useRightPanelStore.getState();
  const drafts = useComposerDraftStore.getState();
  drafts.setLogicalProjectDraftThreadId(scopedProjectKey(projectRef), projectRef, opened.draftId, {
    threadId: opened.threadId,
  });
  return {
    panel,
    [Symbol.dispose]() {
      useRightPanelStore.setState(panel);
      useComposerDraftStore.setState(drafts);
    },
  };
}

it("keeps ordinary chat shortcuts in split view, including a draft under a maximized workspace", () => {
  using state = prepareDraft();
  const owns = (pathname: string, params = {}) =>
    workspaceOwnsNewThread({
      state: { matches: [{ pathname, params }] },
    } as unknown as AnyRouter);
  const thread = scopeThreadRef(primary, ThreadId.make("current"));
  expect(owns("/crm/issues/3")).toBe(true);
  state.panel.openPanther(thread, { section: "mail", href: "/mail" });
  expect(owns("/local/current", thread)).toBe(false);
  state.panel.setMaximized(thread, true);
  expect(owns("/local/current", thread)).toBe(true);
  expect(owns("/draft/draft", { draftId: opened.draftId })).toBe(true);
  state.panel.open(thread, "diff");
  state.panel.setMaximized(thread, true);
  expect(owns("/local/current", thread)).toBe(false);
  state.panel.close(thread);
  expect(owns("/local/current", thread)).toBe(false);
});

it("never falls through to another machine when the chosen project or local scratch is unavailable", async () => {
  using _toast = vi.spyOn(toastManager, "add").mockReturnValue("test");
  using _primary = vi.spyOn(shell, "expectsPrimaryEnvironment").mockReturnValue(true);
  using _id = vi.spyOn(environments, "readPrimaryEnvironmentId").mockReturnValue(primary);
  using _canOperate = vi.spyOn(access, "readEnvironmentScope").mockReturnValue(true);
  using selected = vi
    .spyOn(checkout, "readTitlecatProject")
    .mockReturnValue({ ref: null, project: null });
  const actions = scratch();
  const open = vi.fn(async () => opened);
  expect(await openPantherDraft(actions, open)).toBeNull();
  selected.mockReturnValue({ ref: scopeProjectRef(remote, ProjectId.make("repo")), project: null });
  const withLocal = { ...actions, scratchWorkspaceRootFor: () => project.workspaceRoot };
  expect(await openPantherDraft(withLocal, open)).toBeNull();
  expect(actions.openScratchProject).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it("does not deliver a draft for attachments after an account switch or a project remap", async () => {
  using state = prepareDraft();
  using _toast = vi.spyOn(toastManager, "add").mockReturnValue("test");
  using _primary = vi.spyOn(shell, "expectsPrimaryEnvironment").mockReturnValue(true);
  using _id = vi.spyOn(environments, "readPrimaryEnvironmentId").mockReturnValue(primary);
  using _canOperate = vi.spyOn(access, "readEnvironmentScope").mockReturnValue(true);
  using _checkout = vi
    .spyOn(checkout, "readTitlecatProject")
    .mockReturnValue({ ref: null, project: null });
  using epoch = vi.spyOn(auth, "titlecatSessionEpoch").mockReturnValue(0);
  const actions = { ...scratch(), scratchWorkspaceRootFor: () => project.workspaceRoot };
  const open = vi.fn(async () => opened);
  const thread = scopeThreadRef(primary, opened.threadId);
  state.panel.openPanther(thread, { section: "crm", href: "/crm" });
  state.panel.setMaximized(thread, true);
  expect(await openPantherDraft(actions, open)).toEqual({
    draftId: opened.draftId,
    threadRef: thread,
  });
  open.mockImplementationOnce(async () => {
    epoch.mockReturnValue(1);
    return opened;
  });
  expect(await openPantherDraft(actions, open)).toBeNull();
  const other = scopeProjectRef(remote, projectRef.projectId);
  useComposerDraftStore
    .getState()
    .setLogicalProjectDraftThreadId(scopedProjectKey(projectRef), other, opened.draftId, {
      threadId: opened.threadId,
    });
  expect(await openPantherDraft(actions, open)).toBeNull();
});
