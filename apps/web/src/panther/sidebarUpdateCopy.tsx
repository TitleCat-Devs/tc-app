import { FORK_APP_NAME } from "@t3tools/shared/forkBrand";
import { useGT, useLocale } from "gt-react";

import type { UpdateEverythingRow } from "~/components/sidebar/updateEverything.logic";
import { DEFAULT_LOCALE } from "~/i18n/locales";

const list = new Intl.ListFormat(DEFAULT_LOCALE);

export function localUpdateTooltip(description: string) {
  return `${FORK_APP_NAME} · ${description}`;
}

export function updateToolName(provider: string) {
  return provider === "Claude" ? "Claude Code" : provider;
}

export function UpdatePlaceholder({ checking }: { readonly checking: boolean }) {
  const gt = useGT();
  return <span className="text-muted-foreground">{checking ? gt`Checking…` : gt`Unchanged`}</span>;
}

export function useSidebarUpdateCopy(
  rows: ReadonlyArray<UpdateEverythingRow>,
  version: string | null,
  checking = false,
) {
  const locale = useLocale();
  if (locale !== DEFAULT_LOCALE || rows.length === 0) return null;

  // A version can belong to a server, and remote desktop apps use their own release feed.
  const local = rows.some((row) => row.app === "this-app");
  const servers = rows.filter((row) => row.app === "server").length;
  const desktops = rows.filter((row) => row.app === "desktop-app").length;
  const tools = [...new Set(rows.flatMap((row) => row.providers))].map(updateToolName);
  const targets: string[] = [];
  if (local) targets.push(FORK_APP_NAME);
  if (servers) {
    const name = local ? "server" : `${FORK_APP_NAME} server`;
    targets.push(servers === 1 ? `the ${name}` : `${servers} ${name}s`);
  }
  if (desktops) {
    const name = local ? "remote desktop app" : `remote ${FORK_APP_NAME} app`;
    targets.push(desktops === 1 ? `the ${name}` : `${desktops} ${name}s`);
  }
  if (tools.length > 2) targets.push(`${tools.length} coding tools`);
  else targets.push(...tools);
  if (targets.length === 0) return null;

  const details: string[] = [];
  if (local) {
    details.push(
      `${FORK_APP_NAME} will restart to install ${version ? `version ${version}` : "the update"}. If local threads are busy, you’ll be prompted when they’re idle.`,
    );
  } else if (servers && version) {
    details.push(
      `${servers === 1 ? "The server" : "The servers"} will update to version ${version}.`,
    );
  }
  if (checking) details.push("Checking for more updates…");
  else if (!local) {
    details.push(
      servers || desktops
        ? "This app won’t change."
        : `${FORK_APP_NAME} will stay on its current version.`,
    );
  }

  const action = `Update ${list.format(targets)}`;
  return {
    action,
    title: `${action}?`,
    description: details.join(" "),
    toolsLabel: "Coding tools",
  };
}
