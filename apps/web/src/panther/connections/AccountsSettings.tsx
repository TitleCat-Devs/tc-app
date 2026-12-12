import { SettingsPageContainer } from "../../components/settings/settingsLayout";
import { AccountRows } from "./AccountRows";

export function AccountsSettings() {
  return (
    <SettingsPageContainer className="gap-5 px-3 sm:px-6">
      <AccountRows mode="settings" />
    </SettingsPageContainer>
  );
}
