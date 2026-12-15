import type { WebContents } from "electron";

/** Slack and Calendar are persistent guests outside the T3 preview shortcut handler. */
export function installWebAppShortcuts(contents: WebContents, platform: NodeJS.Platform) {
  contents.on("before-input-event", (event, input) => {
    if (
      input.type !== "keyDown" ||
      input.isComposing ||
      input.alt ||
      input.shift ||
      (platform === "darwin" ? !input.meta || input.control : !input.control || input.meta) ||
      input.key.toLowerCase() !== "r"
    )
      return;
    // Other guests in the same window can also report isFocused().
    if (!contents.isFocused() || !contents.focusedFrame) return;
    event.preventDefault();
    if (!input.isAutoRepeat) contents.reload();
  });
}
