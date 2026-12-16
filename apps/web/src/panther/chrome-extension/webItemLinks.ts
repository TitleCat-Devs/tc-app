import type { ScopedThreadRef } from "@t3tools/contracts";

import type { ItemRef } from "../links/itemRef";
import { linkChromeTitlecatRecords } from "../records/recordsApi";
import { requestTitlecat } from "../titlecat/titlecatAdmin";
import { CHROME_CAPTURE_OBJECT_KIND, chromeSidePanel } from "./runtime";
import { chromeItemLinksPath } from "./webItems";

export async function linkChromeItems(
  thread: ScopedThreadRef,
  links: readonly ItemRef[],
  title?: string,
) {
  const grouped = new Map<string | undefined, Set<string>>();
  for (const link of links) {
    if (link.kind !== CHROME_CAPTURE_OBJECT_KIND) continue;
    const account = link.group;
    const keys = grouped.get(account) ?? new Set<string>();
    keys.add(link.id);
    grouped.set(account, keys);
  }
  if (!grouped.size && !links.some((item) => item.kind === "titlecat-record")) return;
  const results = await Promise.allSettled([
    linkChromeTitlecatRecords(thread, links),
    ...Array.from(grouped, ([account, keys]) =>
      requestTitlecat(chromeItemLinksPath, {
        method: "PUT",
        read: true,
        body: { ...thread, title: title?.trim().slice(0, 200), keys: [...keys], account },
      }),
    ),
  ]);
  void chromeSidePanel()
    ?.runtime.sendMessage({ type: "pantherItemSessionsChanged" })
    .catch(() => undefined);
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}
