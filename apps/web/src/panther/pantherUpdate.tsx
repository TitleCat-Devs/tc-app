import { useAtomValue } from "@effect/atom-react";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { DesktopUpdateState } from "@t3tools/contracts";
import { rebrandDisplayStrings } from "@t3tools/shared/forkBrand";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { useEffect } from "react";

import { toastManager } from "../components/ui/toast";
import { environmentCatalog } from "../connection/catalog";
import { isDesktopLocalConnectionTarget } from "../connection/desktopLocal";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { liveShellEnvironmentIdsAtom } from "../state/shell";
import { environmentThreadShells } from "../state/threads";
import { sessionActivity } from "./home/homeLogic";

function active(shell: EnvironmentThreadShell) {
  return (
    shell.deletedAt === null &&
    (shell.hasPendingApprovals ||
      shell.hasPendingUserInput ||
      threadRuntimeIsActive(shell.runtime) ||
      sessionActivity(shell) !== undefined)
  );
}

// Only the backends on this desktop stop when the app restarts. A cached or
// reconnecting environment cannot tell us whether its last action finished.
const localWork = Atom.make((get) => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  if (!catalog.isReady) return null;
  const live = get(liveShellEnvironmentIdsAtom);
  const local = new Set(
    [...enabledEnvironmentIds(catalog)].filter((id) => {
      const target = catalog.entries.get(id)?.target;
      return (
        target &&
        (target._tag === "PrimaryConnectionTarget" || isDesktopLocalConnectionTarget(target))
      );
    }),
  );
  for (const id of local) if (!live.has(id)) return null;
  return get(environmentThreadShells.quietThreadShellsAtom).filter(
    (shell) => local.has(shell.environmentId) && active(shell),
  ).length;
}).pipe(Atom.withLabel("panther:restart-local-work"));

export function readyToRestart() {
  return appAtomRegistry.get(localWork) === 0;
}

export function restartConfirmation(message: string) {
  const count = appAtomRegistry.get(localWork);
  const reason =
    count === null
      ? "Panther can’t verify whether all local threads have finished."
      : count > 0
        ? count === 1
          ? "One local thread is still active."
          : count + " local threads are still active."
        : null;
  return [
    rebrandDisplayStrings(message),
    ...(reason
      ? [reason + " Choose Cancel to wait. Panther will let you know when your threads are idle."]
      : []),
  ].join("\n\n");
}

export function updateLabel(state: DesktopUpdateState | null) {
  if (state?.status === "downloading")
    return state.downloadPercent === null
      ? "Downloading…"
      : Math.floor(state.downloadPercent) + "%";
  if (state?.status === "downloaded") return "Ready";
  return null;
}

let lastOffered: string | null = null;

export function RestartOffer({ version }: { readonly version: string }) {
  const count = useAtomValue(localWork);
  const navigate = useNavigate();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- withdraw the offer if a new task starts or the downloaded version changes
  useEffect(() => {
    if (count !== 0 || lastOffered === version) return;
    let withdrawn = false;
    const offer = toastManager.add({
      type: "success",
      title: "Panther " + version + " is ready",
      description: "Your local threads are idle. Review the update to restart.",
      actionProps: {
        children: "Review update",
        onClick: () => void navigate({ href: "/settings/about#app-version" }),
      },
      onClose: () => {
        if (!withdrawn) lastOffered = version;
      },
    });
    return () => {
      withdrawn = true;
      toastManager.close(offer);
    };
  }, [count, version, navigate]);
  return null;
}
