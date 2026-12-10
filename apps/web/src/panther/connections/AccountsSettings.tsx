import { SettingsPageContainer } from "../../components/settings/settingsLayout";
import { AccountRows } from "./AccountRows";

export function AccountsSettings() {
  return (
    <SettingsPageContainer>
      <AccountRows mode="settings" />
    </SettingsPageContainer>
  );
}
