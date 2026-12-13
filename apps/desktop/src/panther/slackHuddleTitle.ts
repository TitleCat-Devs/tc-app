const HUDDLE_TITLE = '[data-qa="huddle_window_titlebar_title"]';

export function installSlackHuddleTitle() {
  let pageTitle = document.title;
  let huddleTitle: string | null = null;
  let heading: Element | null = null;

  const update = () => {
    if (!heading?.isConnected || !heading.matches(HUDDLE_TITLE)) {
      heading = document.querySelector(HUDDLE_TITLE);
    }
    // Slack also writes the workspace title while a huddle is open.
    if (document.title !== huddleTitle) pageTitle = document.title;
    huddleTitle = heading?.textContent?.replace(/\s+/g, " ").trim() || null;
    const title = huddleTitle ?? pageTitle;
    if (document.title !== title) document.title = title;
  };

  const observer = new MutationObserver(update);
  observer.observe(document, {
    childList: true,
    subtree: true,
    characterData: true,
    attributeFilter: ["data-qa"],
  });
  window.addEventListener("pagehide", () => observer.disconnect(), { once: true });
  update();
}
