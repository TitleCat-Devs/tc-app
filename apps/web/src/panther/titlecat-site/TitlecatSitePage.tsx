import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import { ArrowLeftIcon, ExternalLinkIcon } from "lucide-react";
import { useRef } from "react";

import { usePreviewWebviewConfig } from "../../browser/previewWebviewConfigState";
import { Button } from "../../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { RefreshIcon } from "../../components/ui/refresh-icon";
import { Spinner } from "../../components/ui/spinner";
import { isElectron } from "../../env";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { PantherPage } from "../PantherPage";

const TITLECAT_URL = `https://${TITLECAT_ADMIN_HOSTNAME}/`;
/** Its own browser profile, so TitleCat's sign-in stays out of the one agents drive in previews. */
const TITLECAT_BROWSER_PROFILE = "panther-titlecat";

type TitlecatWebview = HTMLElementTagNameMap["webview"] & {
  readonly canGoBack: () => boolean;
  readonly goBack: () => void;
  readonly reload: () => void;
};

/**
 * The TitleCat web app inside Panther. It refuses to be framed, so desktop shows it in a guest
 * webview on a hardened browser partition of its own and the web build links out instead.
 */
export function TitlecatSitePage() {
  const environmentId = useAtomValue(primaryEnvironmentIdAtom);
  const webviewRef = useRef<TitlecatWebview | null>(null);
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
                onClick={() => {
                  if (webviewRef.current?.canGoBack()) webviewRef.current.goBack();
                }}
              >
                <ArrowLeftIcon />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Reload"
                onClick={() => webviewRef.current?.reload()}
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
        <TitlecatWebviewBody
          environmentId={environmentId}
          onWebview={(webview) => {
            webviewRef.current = webview;
          }}
        />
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

function TitlecatWebviewBody({
  environmentId,
  onWebview,
}: {
  readonly environmentId: EnvironmentId;
  readonly onWebview: (webview: TitlecatWebview | null) => void;
}) {
  const config = usePreviewWebviewConfig(environmentId, TITLECAT_BROWSER_PROFILE);
  if (config === null) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  }
  return (
    <webview
      ref={(element) => onWebview(element as TitlecatWebview | null)}
      src={TITLECAT_URL}
      partition={config.partition}
      webpreferences={config.webPreferences}
      {...(config.preloadUrl ? { preload: config.preloadUrl } : {})}
      className="flex min-h-0 flex-1 bg-background"
    />
  );
}
