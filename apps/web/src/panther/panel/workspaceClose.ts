import { useLayoutEffect } from "react";
import { useStableCallback } from "../../hooks/useStableCallback";
import type { PantherWorkspaceHost } from "./pantherRouter";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import type { EnvironmentId } from "@t3tools/contracts";

type Check = (destination?: string) => Promise<boolean> | boolean;

// Panther tabs move between threads and the standalone workspace within one environment.
const checks = new Map<EnvironmentId, Map<string, Set<Check>>>();

export function guardWorkspaceClose(environment: EnvironmentId, id: string, check: Check) {
  const tabs = checks.get(environment) ?? new Map<string, Set<Check>>();
  const guards = tabs.get(id) ?? new Set<Check>();
  guards.add(check);
  tabs.set(id, guards);
  checks.set(environment, tabs);
  return () => {
    guards.delete(check);
    if (!guards.size) tabs.delete(id);
    if (!tabs.size) checks.delete(environment);
  };
}

export function useWorkspaceCloseGuard(host: PantherWorkspaceHost | null, check: Check) {
  const environment = host?.environmentId ?? host?.threadRef?.environmentId;
  const id = host?.surfaceId;
  const current = useStableCallback(check);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tab replacement and bulk close must consult the mounted editor before removing its surface
  useLayoutEffect(() => {
    if (environment && id) return guardWorkspaceClose(environment, id, current);
  }, [environment, id, current]);
}

export function beforeWorkspaceClose(
  environment: EnvironmentId,
  surfaces: readonly { readonly id: string }[],
  proceed: () => void,
  blocked: (id: string) => void,
  destination?: string,
) {
  const tabs = checks.get(environment);
  if (!tabs) return proceed();
  const epoch = titlecatSessionEpoch();
  const pending = surfaces.flatMap(({ id }) =>
    Array.from(tabs.get(id) ?? [], (check) => ({ id, check })),
  );
  const next = (index: number) => {
    const guard = pending[index];
    if (!guard) return proceed();
    const advance = (allowed: boolean) => {
      if (epoch !== titlecatSessionEpoch()) return;
      if (allowed) next(index + 1);
      else blocked(guard.id);
    };
    const result = guard.check(destination);
    if (typeof result === "boolean") advance(result);
    else void result.then(advance, () => advance(false));
  };
  next(0);
}
