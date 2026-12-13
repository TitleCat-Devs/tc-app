import { TITLECAT_ADMIN_HOSTNAME } from "../forkBrand.ts";

// The same action appears in React and in isolated desktop pages without React.
export const ADD_TO_THREAD_TOOLTIP = "Add to thread. Shift-click to start a new thread.";
export const ADD_TO_THREAD_PATH =
  "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2zM12 7v6M9 10h6";

export function isTitlecatFilesPage(address: string) {
  const page = URL.parse(address);
  return (
    page?.origin === "https://" + TITLECAT_ADMIN_HOSTNAME &&
    !page.username &&
    !page.password &&
    /^\/title-commitments\/?$/.test(page.pathname)
  );
}
