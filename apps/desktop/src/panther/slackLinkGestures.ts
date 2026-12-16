import { ipcRenderer } from "electron";

import { PANTHER_SLACK_LINK_CLICK_CHANNEL } from "./channels.ts";

export function installSlackLinkGestures() {
  window.addEventListener(
    "click",
    (event) => {
      if (
        !event.isTrusted ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        !(event.target instanceof Element)
      )
        return;
      const link = event.target.closest<HTMLAnchorElement>("a[href]");
      if (link) {
        if (
          link.protocol !== "https:" ||
          link.origin === window.origin ||
          link.hasAttribute("download")
        )
          return;
        if (
          ipcRenderer.sendSync(PANTHER_SLACK_LINK_CLICK_CHANNEL, link.href, event.metaKey) === true
        ) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }
      const button = event.target.closest("button, [role=button]");
      if (
        (button?.getAttribute("aria-label") ?? button?.textContent)?.trim() === "Open commitment"
      ) {
        // Slack may call window.open in its click handler. Main needs the modifier before that runs.
        ipcRenderer.sendSync(PANTHER_SLACK_LINK_CLICK_CHANNEL, null, event.metaKey);
      }
    },
    true,
  );
}
