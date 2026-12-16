import { Globe2Icon } from "lucide-react";
import { SettingsPageContainer } from "../../components/settings/settingsLayout";
import { toastManager } from "../../components/ui/toast";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { supportsWorkBrowser } from "../panel/pantherSurface";
import { SegmentedControl, SegmentedControlItem } from "../ui/SegmentedControl";
import { AccountRows } from "./AccountRows";
import { ConnectionGroup, ConnectionRow } from "./ConnectionLayout";

function ExternalLinkBrowser() {
  const browser = useClientSettings((settings) => settings.pantherSlackLinkTarget ?? "persistent");
  return (
    <ConnectionGroup title="Browser">
      <ConnectionRow
        icon={Globe2Icon}
        title="Open external links in"
        description="Hold ⌘ while clicking to use the other browser. Right-click a link to choose either browser."
        control={
          <SegmentedControl
            aria-label="Open external links in"
            value={browser}
            onValueChange={(value) => {
              if (!value) return;
              void updateClientSettings({ pantherSlackLinkTarget: value }).catch(() =>
                toastManager.add({
                  type: "error",
                  title: "Couldn’t save your browser choice",
                }),
              );
            }}
          >
            <SegmentedControlItem value="persistent">Persistent browser</SegmentedControlItem>
            <SegmentedControlItem value="chrome">Google Chrome</SegmentedControlItem>
          </SegmentedControl>
        }
      />
    </ConnectionGroup>
  );
}

export function AccountsSettings() {
  return (
    <SettingsPageContainer className="gap-5 px-3 sm:px-6">
      <AccountRows mode="settings" />
      {supportsWorkBrowser() ? <ExternalLinkBrowser /> : null}
    </SettingsPageContainer>
  );
}
