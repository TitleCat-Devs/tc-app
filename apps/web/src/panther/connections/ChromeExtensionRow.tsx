import { PANTHER_CHROME_STORE_URL } from "@t3tools/shared/forkBrand";
import { PuzzleIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import { ConnectionRow } from "./ConnectionLayout";

export function ChromeExtensionRow() {
  const desktop = window.desktopBridge;
  if (!desktop) return null;

  async function openStore() {
    try {
      if (await desktop?.openPantherChromeStore?.()) return;
      if (await desktop?.openExternal(PANTHER_CHROME_STORE_URL)) return;
    } catch {
      // The listing can also be opened from Chrome directly.
    }
    toastManager.add({ type: "error", title: "Couldn't open the Chrome Web Store." });
  }

  return (
    <ConnectionRow
      icon={PuzzleIcon}
      title="Panther for Chrome"
      description="Open Panther threads and add pages from your work Chrome profile."
      control={
        <Button size="sm" variant="outline" onClick={() => void openStore()}>
          Add to Chrome
        </Button>
      }
    />
  );
}
