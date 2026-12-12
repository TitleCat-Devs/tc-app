import { ChevronDownIcon, ChromeIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { toastManager } from "../../components/ui/toast";
import { recordLocator, type RecordLocator } from "./recordLinks";

export function TitlecatChromeButton({
  record,
  compact = false,
  isCurrent,
}: {
  readonly record: RecordLocator;
  readonly compact?: boolean;
  readonly isCurrent?: () => boolean;
}) {
  const showMenu = window.desktopBridge?.showTitlecatChromeMenu;
  const locator = recordLocator(record.kind, record.id);
  if (!showMenu || !locator) return null;
  const { kind, id } = locator;
  if (kind !== "commitment" && kind !== "order") return null;

  const open = async () => {
    if (isCurrent && !isCurrent()) return;
    const result = await showMenu({ kind, id }).catch(() => "unavailable");
    if (result === "unavailable") {
      toastManager.add({
        type: "error",
        title: "Couldn’t open Google Chrome",
        description:
          "Make sure Google Chrome is installed on this Mac and opens from Applications, then try again.",
      });
    }
  };

  return (
    <SharedTooltipTrigger
      label="Open in Chrome or get the TitleCat extension. Chrome uses its own TitleCat sign-in."
      render={
        <Button
          type="button"
          size={compact ? "icon-xs" : "xs"}
          variant="ghost-muted"
          aria-label="Open in Chrome"
          aria-haspopup="menu"
          onClick={(event) => {
            if (event.isTrusted) void open();
          }}
        />
      }
    >
      <ChromeIcon />
      {compact ? null : (
        <>
          Open in Chrome <ChevronDownIcon />
        </>
      )}
    </SharedTooltipTrigger>
  );
}
