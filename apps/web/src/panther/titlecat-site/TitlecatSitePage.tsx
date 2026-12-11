import { useAtomValue } from "@effect/atom-react";
import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import { ArrowLeftIcon, ExternalLinkIcon } from "lucide-react";
import { use, useEffect } from "react";

import { BrowserSurfaceSlot } from "../../browser/BrowserSurfaceSlot";
import { HiddenThreadContext } from "../../components/chat/backgroundThread";
import { Button } from "../../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { RefreshIcon } from "../../components/ui/refresh-icon";
import { Spinner } from "../../components/ui/spinner";
import { isElectron } from "../../env";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { PantherPage } from "../PantherPage";
import {
  activatePantherWebview,
  pantherWebviewGoBack,
  pantherWebviewReload,
  pantherWebviewTabId,
  usePantherWebviewStore,
} from "../webview/pantherWebviewStore";

const TITLECAT_URL = `https://${TITLECAT_ADMIN_HOSTNAME}/`;

/**
 * The TitleCat web app inside Panther. Desktop displays the persistent app-root TitleCat webview on
 * its own hardened browser partition; the web build links out instead.
 */
export function TitlecatSitePage() {
  const environmentId = useAtomValue(primaryEnvironmentIdAtom);
  const canEmbed = isElectron && environmentId !== null;
  return (
    <PantherPage
      title="TitleCat"
      actions={
        <>
          {canEmbed ? (
            <>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Back"
                onClick={() => pantherWebviewGoBack("titlecat")}
              >
                <ArrowLeftIcon />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Reload"
                onClick={() => pantherWebviewReload("titlecat")}
              >
                <RefreshIcon size="md" />
              </Button>
            </>
          ) : null}
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Open in browser"
            render={<a href={TITLECAT_URL} target="_blank" rel="noreferrer" />}
          >
            <ExternalLinkIcon />
          </Button>
        </>
      }
    >
      {canEmbed ? (
        <TitlecatWebviewBody />
      ) : (
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>TitleCat opens in the desktop app</EmptyTitle>
            <EmptyDescription>
              TitleCat can’t be embedded in a browser tab, so it opens in a new one here.
            </EmptyDescription>
          </EmptyHeader>
          <Button size="sm" render={<a href={TITLECAT_URL} target="_blank" rel="noreferrer" />}>
            Open TitleCat
            <ExternalLinkIcon />
          </Button>
        </Empty>
      )}
    </PantherPage>
  );
}

function TitlecatWebviewBody() {
  const panelHost = usePantherPanelHost();
  const hiddenThread = use(HiddenThreadContext);
  const visible = !hiddenThread && (panelHost === null || panelHost.active);
  const domReady = usePantherWebviewStore((state) => Boolean(state.domReady.titlecat));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- activates the persistent app-root TitleCat webview on first open
  useEffect(() => {
    activatePantherWebview("titlecat");
  }, []);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <BrowserSurfaceSlot
        tabId={pantherWebviewTabId("titlecat")}
        visible={visible}
        className="flex min-h-0 flex-1 bg-background"
      />
      {!domReady ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/80">
          <Spinner />
        </div>
      ) : null}
    </div>
  );
}
