import { ChromeIcon } from "lucide-react";

import { IconAction } from "../ui/IconAction";
import { toastManager } from "../../components/ui/toast";
import { recordLocator, type RecordLocator } from "./recordLinks";

export function TitlecatChromeButton({
  record,
  toolbar = false,
  isCurrent,
}: {
  readonly record: RecordLocator;
  readonly toolbar?: boolean;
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
    <IconAction
      toolbar={toolbar}
      label="Open in Chrome"
      tooltip="Open in Chrome or get the TitleCat extension. Chrome uses its own TitleCat sign-in."
      aria-haspopup="menu"
      onClick={(event) => {
        if (event.isTrusted) void open();
      }}
    >
      <ChromeIcon />
    </IconAction>
  );
}
