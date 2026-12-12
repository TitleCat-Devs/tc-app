import type { DesktopUpdateState } from "@t3tools/contracts";
import { FORK_APP_NAME } from "@t3tools/shared/forkBrand";

export function menuUpdateTitle(state: DesktopUpdateState) {
  if (state.status === "downloading") {
    const percent = state.downloadPercent;
    return (
      FORK_APP_NAME +
      " update downloading" +
      (percent === null ? "…" : " (" + Math.floor(percent) + "%)")
    );
  }
  if (state.status === "downloaded" && state.downloadedVersion) {
    return FORK_APP_NAME + " " + state.downloadedVersion + " ready to install…";
  }
  return null;
}
